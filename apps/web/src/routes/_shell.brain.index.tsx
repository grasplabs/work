import type { Gap, Workspace } from "@grasp-os/shared/brain";
import { isAdmin } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  useNavigate,
  useRouteContext,
} from "@tanstack/react-router";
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
import { atlasOf, REGION_IDS, signalPaths } from "../brain/brain-atlas.ts";
import type { Atlas, RegionId } from "../brain/brain-atlas.ts";
import { useBrainData } from "../brain/brain-data.ts";
import { BrainOverview } from "../brain/brain-overview.tsx";
import type { Brain } from "../brain/brain.ts";
import type { BrainDots } from "../brain/dot-ink.ts";
import { brainCloudReady } from "../brain/dot-shapes.ts";
import { useLessMotion } from "../brain/less-motion.ts";
import { beginNoteReveal } from "../brain/note-reveal.tsx";
import { isRegion } from "../brain/region-id.ts";
import { SpacePage } from "../brain/space-page.tsx";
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
): AtlasView & { think?: string; view?: "map" } => {
  const group = textOf(search.group);
  const note = textOf(search.note);
  const think = textOf(search.think);
  return {
    ...(isRegion(search.region) ? { region: search.region } : {}),
    ...(group === undefined ? {} : { group }),
    ...(note === undefined ? {} : { note }),
    ...(think === undefined ? {} : { think }),
    ...(search.view === "map" ? { view: "map" as const } : {}),
  };
};

/** A view as the address writes it: only what it has. */
const searchOf = (
  view: AtlasView,
  mode?: "map"
): AtlasView & { view?: "map" } => ({
  ...(view.region === undefined ? {} : { region: view.region }),
  ...(view.group === undefined ? {} : { group: view.group }),
  ...(view.note === undefined ? {} : { note: view.note }),
  ...(mode === "map" ? { view: "map" as const } : {}),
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

/** Whether a key was meant for what is typed in, or for the browser. */
/** Whether two layouts of a region hold the same neurons, in the same order. */
const sameNeurons = (one: Neuron[], other: Neuron[]): boolean =>
  one.length === other.length &&
  one.every((neuron, index) => neuron.id === other[index]?.id);

const keyIsElsewhere = (event: KeyboardEvent): boolean => {
  const typing =
    event.target instanceof Element &&
    event.target.closest('input, textarea, [contenteditable="true"]') !== null;
  return typing || event.metaKey || event.ctrlKey || event.altKey;
};

/** Enter on a button or a link is that one's own. */
const keyOnControl = (event: KeyboardEvent): boolean =>
  event.target instanceof Element && event.target.closest("button, a") !== null;

/**
 * The brain as an atlas, with the whole canvas to itself: the whole brain, a region up close, or
 * one note in it, kept in the address so back and forward step through where you have been. In
 * its corners sit what a dot says and the zoom. A note opens its own page, full screen: the camera
 * goes in on its neuron, whose dots then build the page. The keys: arrows move between regions or
 * notes, Enter goes into a region or opens the note, Escape steps out.
 */
const AtlasMapView = () => {
  const { t } = useLingui();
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
  // The keys' place on the whole brain, before it is entered.
  const [cursor, setCursor] = useState(-1);
  const pointed = region === undefined ? REGION_IDS[cursor] : undefined;
  // The note the camera is going in on, on its way to its page. Leaving the view it began in
  // (a crumb, a group, the browser's back) ends it: the note may not be on the next one.
  const [dive, setDive] = useState<string>();
  const viewKey = JSON.stringify(searchOf(view, "map"));
  const [diveView, setDiveView] = useState(viewKey);
  if (viewKey !== diveView) {
    setDiveView(viewKey);
    setDive(undefined);
  }
  const { neuron } = inHandOf(ws, neurons, view.note);

  // Going anywhere in the brain keeps map mode active and puts thinking away.
  const go = (next: AtlasView) => {
    setCursor(-1);
    thinking.putAway();
    void navigate({ search: searchOf(next, "map") });
  };
  const backToBrowse = () => {
    thinking.putAway();
    void navigate({
      search: region === undefined ? {} : { region },
    });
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

  // Enter goes into what the keys chose: a region, a folder, a note.
  const enter = () => {
    const chosen = REGION_IDS[cursor];
    const [noteId] = neuron?.noteIds ?? [];
    if (region === undefined && chosen !== undefined) {
      go({ region: chosen });
    } else if (neuron?.kind === "cluster") {
      go({ region, group: clusterFolder(neuron.id) });
    } else if (noteId !== undefined) {
      open(noteId);
    }
  };

  const arrow = (forward: boolean) => {
    if (region === undefined) {
      setCursor(
        (cursor + (forward ? 1 : -1) + REGION_IDS.length) % REGION_IDS.length
      );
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
    } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      arrow(true);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      arrow(false);
    }
  };
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  });

  return (
    <div {...stylex.props(page.column)}>
      <AtlasToolbar
        browseLabel={region === undefined ? t`Overview` : t`Pages`}
        {...(groups.length > 0
          ? {
              groups: {
                items: groups,
                total: groups.reduce((sum, each) => sum + each.count, 0),
                ...(group === undefined ? {} : { selected: group }),
                onSelect: (key?: string) => {
                  go({ region, group: key });
                },
              },
            }
          : {})}
        mapLabel={region === undefined ? t`3D Map` : t`Map`}
        onBrowse={backToBrowse}
        onReset={() => controls.current?.reset()}
        onZoom={(factor) => controls.current?.zoom(factor)}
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
        onOpen={open}
        pointed={pointed}
        signals={signals}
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
  );
};

/**
 * Brain landing route: opens into the calm Notion-style Company Knowledge
 * Overview (or a Space page when a space is chosen), with a 1-click switch
 * into the interactive 3D Brain / Space Map.
 */
const BrainIndexPage = () => {
  const { workspace, brain } = useBrainData();
  const { identity } = useRouteContext({ from: "/_shell" });
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/brain/" });
  const showMap =
    search.view === "map" ||
    search.think !== undefined ||
    search.note !== undefined;

  if (showMap) {
    return <AtlasMapView />;
  }

  const atlas = atlasOf(workspace, brain);
  const selectedRegion =
    search.region === undefined
      ? undefined
      : atlas.regions.find(
          (candidate) => candidate.id === search.region && candidate.name !== ""
        );

  if (selectedRegion !== undefined) {
    return (
      <SpacePage
        brain={brain}
        canOrganize={isAdmin(identity.role)}
        onOpenMap={() => {
          void navigate({
            search: { region: selectedRegion.id, view: "map" },
          });
        }}
        region={selectedRegion}
        workspace={workspace}
      />
    );
  }

  return (
    <BrainOverview
      admin={isAdmin(identity.role)}
      atlas={atlas}
      brain={brain}
      onOpenMap={() => {
        void navigate({ search: { view: "map" } });
      }}
      workspace={workspace}
    />
  );
};

const page = stylex.create({
  // Full-bleed atlas filling the entire card, with the combined controls floating top-left.
  column: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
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
  component: BrainIndexPage,
});
