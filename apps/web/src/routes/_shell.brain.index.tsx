import type { Gap, Workspace } from "@grasp-os/shared/brain";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { BrainAtlas } from "../brain/atlas-canvas.tsx";
import type { AtlasControls, AtlasView } from "../brain/atlas-canvas.tsx";
import {
  clusterFolder,
  folderHolding,
  MAP_ROOM,
  neuronMap,
  regionGroups,
} from "../brain/atlas-map.ts";
import type { Neuron, RegionGroup } from "../brain/atlas-map.ts";
import { AtlasToolbar, legendCorner } from "../brain/atlas-overlays.tsx";
import type { Spot } from "../brain/atlas-overlays.tsx";
import { atlasOf, signalPaths } from "../brain/brain-atlas.ts";
import type { Atlas, RegionId } from "../brain/brain-atlas.ts";
import { countRows, inCompanyOrder, TOOLS } from "../brain/brain-counts.ts";
import type { Lighting, Place } from "../brain/brain-counts.ts";
import { useBrainData } from "../brain/brain-data.ts";
import type { Brain } from "../brain/brain.ts";
import type { BrainDots } from "../brain/dot-ink.ts";
import { brainCloudReady } from "../brain/dot-shapes.ts";
import { useLessMotion } from "../brain/less-motion.ts";
import { beginNoteReveal } from "../brain/note-reveal.tsx";
import { isRegion } from "../brain/region-id.ts";
import { RegionList } from "../brain/region-list.tsx";
import { useBrainThinking } from "../brain/thinking/brain-thinking.ts";
import { ThinkingDive } from "../brain/thinking/dive.tsx";
import { useChatLayout } from "../chat/chat-layout.ts";
import type { ChatLayout } from "../chat/chat-layout.ts";
import { useChatBarShown } from "../chat/global-chat.tsx";

// The brain's own address: the brain as an atlas, as in the prototype
// (`routes/brain/index.tsx`). The prototype's chat at its foot, which tells
// a region's story and answers its open questions there, is the app's own
// chat here (chat/global-chat.tsx), the same on every page: the atlas keeps
// its bar clear, and lights nothing until an answer can name notes. While
// Grasp answers in it and shows its thinking, the brain plays it as a dive
// over the atlas (brain/thinking/*), the legend stepping aside; "See it in
// the brain" plays an answer's thinking again (`?think=`).

/** What the full-bleed brain keeps clear, in pixels: top for the floating pill, bottom for the chat bar when docked at the foot. */
const CLEAR_TOP = 52;
const CLEAR_BOTTOM_BAR = 84;
const CLEAR_BOTTOM_PLAIN = 16;

/** Nothing is lit by the chat: the brain fires what it holds. */
const LIT: string[] = [];

/** A value of the address that reads as text. */
const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** The view in the address: only what reads as one; and an answer's thinking to play again. */
const validateSearch = (
  search: Record<string, unknown>
): AtlasView & { think?: string } => {
  const group = textOf(search.group);
  const note = textOf(search.note);
  const think = textOf(search.think);
  return {
    ...(isRegion(search.region) ? { region: search.region } : {}),
    ...(group === undefined ? {} : { group }),
    ...(note === undefined ? {} : { note }),
    ...(think === undefined ? {} : { think }),
  };
};

/** A view as the address writes it: only what it has. */
const searchOf = (view: AtlasView): AtlasView => ({
  ...(view.region === undefined ? {} : { region: view.region }),
  ...(view.group === undefined ? {} : { group: view.group }),
  ...(view.note === undefined ? {} : { note: view.note }),
});

/**
 * What the address shows: a note alone in it, as a note's own page sends it, opens its region; a
 * note in hand inside a folded folder, as "Show in the brain" sends it, opens that folder, so it
 * is there to see. With the folders the region can be narrowed to.
 */
const viewOf = (
  search: AtlasView,
  atlas: Atlas,
  brain: Brain
): { view: AtlasView; groups: RegionGroup[] } => {
  const { note } = search;
  const region =
    search.region ?? (note === undefined ? undefined : atlas.home.get(note));
  if (region === undefined) {
    return { view: { note }, groups: [] };
  }
  const groups = regionGroups(region, atlas);
  const holding =
    note !== undefined && search.group === undefined
      ? folderHolding(region, atlas, brain, note)
      : undefined;
  const asked = search.group ?? holding;
  const group = groups.some((each) => each.key === asked) ? asked : undefined;
  return { view: { region, group, note }, groups };
};

/** What is in hand: an open question; or a neuron, one note or a folder of them. */
const inHandOf = (
  ws: Workspace,
  neurons: Neuron[],
  note: string | undefined
): { gap?: Gap; neuron?: Neuron } => {
  if (note === undefined) {
    return {};
  }
  const gap = ws.gaps.find(
    (each) => each.id === note && each.closedAt === undefined
  );
  if (gap) {
    return { gap };
  }
  return {
    neuron: neurons.find(
      (each) => each.id === note || each.noteIds.includes(note)
    ),
  };
};

/** The brain with what Grasp's thinking found in it: new links between the teams that said the same. */
const withLearned = (
  brain: Brain,
  learned: readonly [string, string][]
): Brain =>
  learned.length === 0
    ? brain
    : { ...brain, edges: [...brain.edges, ...learned] };

/** The atlas of `brain`: `readAtlas`, laid out already, while it is still the brain as `read`. */
const atlasWith = (
  ws: Workspace,
  brain: Brain,
  read: Brain,
  readAtlas: Atlas
): Atlas => (brain === read ? readAtlas : atlasOf(ws, brain));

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
const aboutView = (region: RegionId | undefined): AtlasView =>
  region === undefined ? {} : { region };

/** Where the keys go from a note in a region: the next or the one before, round and round. */
const nextNeuron = (
  neurons: Neuron[],
  current: string | undefined,
  forward: boolean
): Neuron | undefined => {
  const at = neurons.findIndex((each) => each.id === current);
  if (at === -1) {
    return forward ? neurons[0] : neurons.at(-1);
  }
  return neurons[(at + (forward ? 1 : -1) + neurons.length) % neurons.length];
};

/** One step out: from a note to its region or folder, from a folder to its region, from a region to the whole brain. */
const stepOut = (view: AtlasView): AtlasView | undefined => {
  if (view.note !== undefined) {
    return { region: view.region, group: view.group };
  }
  if (view.group !== undefined) {
    return { region: view.region };
  }
  return view.region === undefined ? undefined : {};
};

/** Whether two layouts of a region hold the same neurons, in the same order. */
const sameNeurons = (one: Neuron[], other: Neuron[]): boolean =>
  one.length === other.length &&
  one.every((neuron, index) => neuron.id === other[index]?.id);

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

/**
 * The arrows are the page's only while focus is on the page itself or on the map, and on no control
 * there (a region's name, a note's, the thinking's): in the list, the toolbar, the sidebar or any
 * other widget, and on a control, they are that one's own, as they are once handled.
 */
const arrowIsElsewhere = (event: KeyboardEvent): boolean => {
  const { target } = event;
  if (event.defaultPrevented || keyOnControl(event)) {
    return true;
  }
  if (
    !(target instanceof Element) ||
    target === document.body ||
    target === document.documentElement
  ) {
    return false;
  }
  return target.closest("[data-brain-map]") === null;
};

/**
 * The brain as an atlas, with the whole canvas to itself: the whole brain, a region up close, or
 * one note in it, kept in the address so back and forward step through where you have been. In
 * its corners sit what a dot says and the zoom. A note opens its own page, full screen: the camera
 * goes in on its neuron, whose dots then build the page. The keys: arrows move between regions or
 * notes, Enter goes into a region or opens the note, Escape steps out.
 */
const AtlasPage = () => {
  const chatLayout = useChatLayout();
  const chatBar = useChatBarShown();
  const clear = {
    top: CLEAR_TOP,
    bottom: chatBar ? CLEAR_BOTTOM_BAR : CLEAR_BOTTOM_PLAIN,
  };
  const { workspace: ws, brain: read } = useBrainData();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/brain/" });
  const reduce = useLessMotion();
  // Grasp's thinking, played over the atlas; what it found stays as new
  // nerves. The atlas is laid out once for the brain as read, and again
  // only once the thinking taught it a link (`learned` is the same array
  // until then), so the compiler keeps both from render to render.
  const readAtlas = atlasOf(ws, read);
  const thinking = useBrainThinking({
    ws,
    brain: read,
    atlas: readAtlas,
    think: search.think,
    still: reduce,
  });
  const brain = withLearned(read, thinking.learned);
  const atlas = atlasWith(ws, brain, read, readAtlas);
  const { view, groups } = viewOf(search, atlas, brain);
  const { region, group } = view;
  // The region's neurons, for the keys: as the atlas lays them out in the room it has, where a folder may be folded into one; until it has, as a roomy page would show them.
  const [laid, setLaid] = useState<{
    region?: RegionId;
    group?: string;
    neurons: Neuron[];
  }>({ neurons: [] });
  const roomy =
    region === undefined
      ? []
      : neuronMap(region, atlas, brain, MAP_ROOM, group).neurons;
  const neurons =
    region !== undefined && laid.region === region && laid.group === group
      ? laid.neurons
      : roomy;
  const signals = signalPaths(ws, atlas);
  const controls = useRef<AtlasControls>(null);
  // The regions in the list's order, which the keys step through on the whole brain.
  const order = inCompanyOrder(atlas).map((each) => each.id);
  // Seen whole, one place is lit on the map and in the list, and Enter goes into it: the one the
  // last event named, an arrow, the pointer or the focus coming onto a region or a row. Letting go
  // of it clears it only where what lit it lets go. Going into a region leaves nothing lit.
  const [lit, setLit] = useState<{ place: Place; by: LitBy }>();
  const [litIn, setLitIn] = useState(region);
  if (litIn !== region) {
    setLitIn(region);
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
  // The note the camera is going in on, on its way to its page. Leaving the view it began in
  // (a crumb, a group, the browser's back) ends it: the note may not be on the next one.
  const [dive, setDive] = useState<string>();
  const viewKey = JSON.stringify(searchOf(view));
  const [diveView, setDiveView] = useState(viewKey);
  if (viewKey !== diveView) {
    setDiveView(viewKey);
    setDive(undefined);
  }
  // The mark of the legend the pointer is on: its dots light up.
  const [spot, setSpot] = useState<Spot>();
  const { neuron } = inHandOf(ws, neurons, view.note);

  // Going anywhere in the brain puts the picture of an answer's thinking away.
  const go = (next: AtlasView) => {
    thinking.putAway();
    void navigate({ search: searchOf(next) });
  };
  // A note's own page. From its neuron, the camera goes in first and its dots build the page.
  const open = (noteId: string) => {
    const onMap = neurons.some(
      (each) => each.kind !== "cluster" && each.noteIds[0] === noteId
    );
    if (onMap && !reduce) {
      setDive(noteId);
    } else {
      void navigate({ to: "/brain/$noteId", params: { noteId } });
    }
  };
  const dived = (dots: BrainDots) => {
    if (dive === undefined) {
      return;
    }
    beginNoteReveal(dots);
    void navigate({ to: "/brain/$noteId", params: { noteId: dive } });
  };

  // Enter goes into what is lit: a region or the list of tools, a folder, a note.
  const enter = () => {
    const [noteId] = neuron?.noteIds ?? [];
    if (litPlace === TOOLS) {
      void navigate({
        to: "/brain/sections/$sectionId",
        params: { sectionId: TOOLS },
      });
    } else if (litPlace !== undefined) {
      go({ region: litPlace });
    } else if (neuron?.kind === "cluster") {
      go({ region, group: clusterFolder(neuron.id) });
    } else if (noteId !== undefined) {
      open(noteId);
    }
  };

  const arrow = (forward: boolean) => {
    if (region === undefined) {
      // From none lit (or the tools), forward is the first region and back the last.
      const at =
        litPlace === undefined || litPlace === TOOLS
          ? -1
          : order.indexOf(litPlace);
      const from = at === -1 && !forward ? order.length : at;
      const next =
        order[(from + (forward ? 1 : -1) + order.length) % order.length];
      if (next !== undefined) {
        setLit({ place: next, by: "keys" });
      }
      return;
    }
    const next = nextNeuron(neurons, view.note, forward);
    if (next) {
      go({ region, group, note: next.id });
    }
  };

  const onKey = (event: KeyboardEvent) => {
    if (keyIsElsewhere(event) || dive !== undefined) {
      return;
    }
    const out =
      thinking.thought === undefined
        ? stepOut(view)
        : aboutView(thinking.about);
    if (event.key === "Escape" && out) {
      go(out);
    } else if (event.key === "Enter" && !keyOnControl(event)) {
      enter();
    } else if (
      ARROWS.has(event.key) &&
      thinking.thought === undefined &&
      !arrowIsElsewhere(event)
    ) {
      event.preventDefault();
      arrow(event.key === "ArrowRight" || event.key === "ArrowDown");
    }
  };
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  });

  const company = brain.notes.find((each) => each.kind === "company");
  return (
    <div {...stylex.props(page.whole)}>
      <div {...stylex.props(page.parts, region === undefined && page.listed)}>
        <div
          {...stylex.props(
            page.column,
            region === undefined && page.columnListed
          )}
        >
          {/* What changes the view, above it: what a dot says, the region's groups, the zoom. */}
          <AtlasToolbar
            {...(groups.length > 0
              ? {
                  groups: {
                    items: groups,
                    total: groups.reduce((sum, each) => sum + each.count, 0),
                    ...(group === undefined ? {} : { selected: group }),
                    onSelect: (key: string | undefined) => {
                      go({ region, group: key });
                    },
                  },
                }
              : {})}
            onReset={() => controls.current?.reset()}
            onSpot={setSpot}
            onZoom={(factor) => controls.current?.zoom(factor)}
            {...(spot === undefined ? {} : { spot })}
          />
          <BrainAtlas
            atlas={atlas}
            brain={brain}
            clear={{
              ...clear,
              corner: legendCorner(groups.length),
              right: 0,
            }}
            controls={controls}
            dive={dive}
            lit={LIT}
            onDived={dived}
            onGo={go}
            onLaid={(shown) => {
              setLaid((before) =>
                before.region === region &&
                before.group === group &&
                sameNeurons(before.neurons, shown)
                  ? before
                  : { region, group, neurons: shown }
              );
            }}
            onLight={light}
            onOpen={open}
            pointed={litPlace === TOOLS ? undefined : litPlace}
            signals={signals}
            spot={spot}
            view={view}
          >
            {/* Grasp's thinking: a dive into the brain over the atlas, which rests under it. */}
            <ThinkingDive
              clear={{ ...clear, right: diveClearOf(chatLayout) }}
              onOpen={open}
              still={reduce}
              thought={thinking.thought}
            />
          </BrainAtlas>
        </div>
        {/* Seen whole, the regions counted, beside the brain or under it. */}
        {region === undefined ? (
          <RegionList
            lit={litPlace}
            onLight={light}
            rows={countRows(atlas)}
            style={page.list}
            title={company?.title ?? ""}
          />
        ) : null}
      </div>
    </div>
  );
};

/** Narrower than this, the list stands under the brain rather than beside it. */
const NARROW = "@container brain-whole (width < 60rem)";

const page = stylex.create({
  // The brain, and seen whole the list: beside it, each in a column of its own that stops above the
  // chat's bar; or on a narrow page under it, the page scrolling down to it, never under the bar.
  whole: {
    containerName: "brain-whole",
    containerType: "inline-size",
    display: "flex",
    flex: 1,
    minHeight: 0,
  },
  parts: {
    display: "flex",
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  listed: {
    flexDirection: { default: "row", [NARROW]: "column" },
    overflowY: { default: null, [NARROW]: "auto" },
  },
  // Full-bleed atlas filling its column, with the combined controls floating top-left.
  column: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
  },
  // Over the list on a narrow page the brain keeps room to be read, and takes more where there is more.
  columnListed: {
    flexGrow: 1,
    flexShrink: { default: 1, [NARROW]: 0 },
    flexBasis: { default: 0, [NARROW]: "26rem" },
  },
  // Beside the brain a column of its own with a hairline before it, scrolling by itself; under it, as
  // long as its rows.
  list: {
    flexShrink: 0,
    boxSizing: "border-box",
    width: { default: "28rem", [NARROW]: "100%" },
    overflowY: { default: "auto", [NARROW]: "visible" },
    paddingInline: space["6"],
    paddingBlockStart: { default: space["12"], [NARROW]: space["4"] },
    // Its last row scrolls clear of what may stand over the chat's bar, taller than the room kept for it (a notice that no AI provider is connected).
    paddingBlockEnd: space["16"],
    borderStyle: "solid",
    borderColor: colors.border,
    borderWidth: 0,
    borderInlineStartWidth: { default: size.hairline, [NARROW]: 0 },
    borderBlockStartWidth: { default: 0, [NARROW]: size.hairline },
  },
});

export const Route = createFileRoute("/_shell/brain/")({
  // Its loader reads with the atlas's dots (dot-shapes.ts), which only this page's
  // own file holds: they come in that file together (vite.config.ts).
  codeSplitGroupings: [["loader", "component"]],
  validateSearch,
  // The atlas's dots, made between frames rather than in its first render
  // (dot-shapes.ts): the shell has usually made them already.
  loader: async () => {
    await brainCloudReady();
  },
  component: AtlasPage,
});
