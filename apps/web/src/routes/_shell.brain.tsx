import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Outlet, useMatches } from "@tanstack/react-router";

import { useArtifactOpen } from "../brain/artifact-open.ts";
import { atlasOf, TEAM_FOLDER } from "../brain/brain-atlas.ts";
import type { Atlas } from "../brain/brain-atlas.ts";
import type { BrainData } from "../brain/brain-data.ts";
import { BrainPending } from "../brain/brain-pending.tsx";
import { brainStyles } from "../brain/brain-styles.ts";
import { buildBrain, folderName, folderTree } from "../brain/brain.ts";
import type { Folder, Note } from "../brain/brain.ts";
import { NoteActions } from "../brain/note-actions.tsx";
import { onArticle } from "../brain/note-page.tsx";
import { NoteReveal } from "../brain/note-reveal.tsx";
import { readBrain } from "../brain/read-brain.ts";
import { useShownPage } from "../current-page.ts";
import { useNeedsTopClearance } from "../frame/calm-page.tsx";
import { PageCrumbs } from "../frame/page-crumbs.tsx";
import { PageNotLoaded } from "../frame/page-states.tsx";
import type { Crumb } from "../frame/site-header.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";

// The Brain, as the prototype lays it out (`routes/brain.tsx`): its
// navigation on the left; on the right the brain itself, an atlas to
// explore, a part's page, or one note. The workspace is read once on the
// way in and built into the brain here, in the person's language:
// switching language reads it again (main.tsx), and so does anything that
// invalidates the router.

/** The onboarding steps the brain's folders are grouped under, by their ids in `Note.path`. */
const steps = new Set(["1 Vision", "2 Inventory"]);

/**
 * Where a note is, as crumbs that each lead somewhere: the brain; its region, which opens it in
 * the brain; for a piece of work, the team whose work it is; for something that came in, the
 * folders on the way, each to its own page when it has one; and the note itself, where you are.
 * A system, an application or a question has no region of its own: the brain, then the note.
 */
const crumbsTo = (
  shown: Note,
  vault: Folder,
  atlas: Atlas,
  brainLabel: string
): Crumb[] => {
  const crumbs: Crumb[] = [{ label: brainLabel, to: "/brain" }];
  const home = atlas.regions.find(
    (each) => each.id === atlas.home.get(shown.id)
  );
  const placed = home?.notes.find((each) => each.id === shown.id);
  const team =
    placed?.path[0] === TEAM_FOLDER
      ? home?.notes.find(
          (each) => each.kind === "team" && each.id === placed.path[1]
        )
      : undefined;
  // A group of one team is often named after it: the name is said once, for the team.
  if (home && home.name !== team?.title) {
    crumbs.push({
      label: home.name,
      to: "/brain",
      search: { region: home.id },
    });
  }
  if (team && shown.kind !== "team") {
    crumbs.push({
      label: team.title,
      to: "/brain/$noteId",
      params: { noteId: team.id },
    });
  }
  if (home?.id === "stem") {
    let folder: Folder | undefined = vault;
    for (const [depth, id] of shown.path.entries()) {
      const key = shown.path.slice(0, depth + 1).join("/");
      folder = folder?.folders.find((each) => each.key === key);
      // The stem is the region itself, and the numbered steps are how the brain fills: neither is where you are.
      const own = folder?.note;
      if (depth === 0 || steps.has(id) || own?.id === shown.id) {
        continue;
      }
      crumbs.push(
        own
          ? {
              label: folderName(id),
              to: "/brain/$noteId",
              params: { noteId: own.id },
            }
          : { label: folderName(id) }
      );
    }
  }
  crumbs.push({ label: shown.title });
  return crumbs;
};

const noteBarStyles = stylex.create({
  // The crumbs and the note's actions in one row, over the page in its own column.
  row: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["4"],
  },
  // A Brain page's column (note-page.tsx): its measure, with its gutter's room before it on a
  // wider window.
  pageColumn: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: {
      default: `calc(44rem + ${space["16"]})`,
      [media.maxSm]: "44rem",
    },
    marginInline: "auto",
    paddingInlineStart: { default: space["16"], [media.maxSm]: 0 },
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    flexShrink: 0,
  },
});

/** Whether `/brain/`'s search asks for the full-bleed 3D map rather than the overview or a space. */
const isBrainMapSearch = (search: unknown): boolean =>
  typeof search === "object" &&
  search !== null &&
  (("view" in search && search.view === "map") ||
    ("think" in search && search.think !== undefined) ||
    ("note" in search && search.note !== undefined));

/** Whether the Brain's 3D map fills the card edge to edge. */
const useBrainMapShown = (): boolean =>
  useMatches({
    select: (matches): boolean => {
      const leaf = matches.at(-1);
      return leaf?.fullPath === "/brain/" && isBrainMapSearch(leaf.search);
    },
    structuralSharing: true,
  });

/** Whether a memory is open in the full-bleed Artifact workspace on Memories. */
const useMemoryOpen = (): boolean =>
  useMatches({
    select: (matches): boolean => {
      const leaf = matches.at(-1);
      if (leaf?.fullPath !== "/brain/memories") {
        return false;
      }
      const { search } = leaf;
      return (
        typeof search === "object" &&
        search !== null &&
        "store" in search &&
        search.store !== undefined &&
        "entity" in search &&
        search.entity !== undefined
      );
    },
    structuralSharing: true,
  });

const BrainLayout = () => {
  const { t } = useLingui();
  const loaded = Route.useLoaderData();
  const shown = useShownPage();
  const isMap = useBrainMapShown();
  const artifactOpen = useArtifactOpen();
  const memoryOpen = useMemoryOpen();
  const cleared = useNeedsTopClearance();
  const noteId =
    shown.route === "/brain/$noteId" ? shown.params.noteId : undefined;
  const brainLabel = t`Brain`;
  if (loaded.state !== "ready") {
    return <PageNotLoaded crumbs={[{ label: brainLabel }]} page={loaded} />;
  }
  const { workspace, brain } = loaded.data;
  const atlas = atlasOf(workspace, brain);
  const note =
    noteId === undefined
      ? undefined
      : brain.notes.find((candidate) => candidate.id === noteId);
  const noteCrumbs = note
    ? crumbsTo(note, folderTree(brain.notes), atlas, brainLabel).slice(0, -1)
    : undefined;
  return (
    <div
      {...stylex.props(
        isMap || artifactOpen || memoryOpen
          ? brainStyles.canvasBody
          : [brainStyles.body, cleared && brainStyles.bodyCleared]
      )}
    >
      {/* The brain, a part or a note; and over them, the layer that carries the brain's dots into a note's page. */}
      <div {...stylex.props(brainStyles.page)}>
        {note === undefined ? null : (
          // Over the note, in the same column as its page: a team's or a subject's, or a Brain page's.
          <div
            {...stylex.props(
              noteBarStyles.row,
              onArticle(note)
                ? brainStyles.noteColumn
                : noteBarStyles.pageColumn
            )}
          >
            <PageCrumbs crumbs={noteCrumbs ?? []} />
            <div {...stylex.props(noteBarStyles.actions)}>
              <NoteActions note={note} workspace={workspace} />
            </div>
          </div>
        )}
        <Outlet />
        <NoteReveal />
      </div>
    </div>
  );
};

export const Route = createFileRoute("/_shell/brain")({
  loader: async ({
    abortController,
    context: { core },
  }): Promise<Loaded<BrainData>> => {
    const [read, syncs] = await Promise.all([
      readBrain(core, abortController.signal),
      loadFromCore(
        core,
        async (session) => await session.brainSources.syncStatus(),
        abortController.signal
      ),
    ]);
    if (read.state !== "ready") {
      return read;
    }
    return {
      state: "ready",
      data: {
        workspace: read.data,
        brain: buildBrain(read.data),
        syncs: syncs.state === "ready" ? syncs.data : null,
      },
    };
  },
  // Never read again while it stays (`stay`): not going from note to note
  // (each read is a page of the brain's records per type), nor when a page
  // of it reads its own data again (an `invalidate` filtered to that page,
  // which otherwise reloads every match still stale). As it is entered or
  // read ahead, the router's own rules (undefined): coming back reads it
  // again, so it shows what the chat saved meanwhile, and a read ahead by
  // a link is kept for the click. An `invalidate` of the Brain itself
  // reads it again. As the App's page does.
  shouldReload: ({ cause }) => (cause === "stay" ? false : undefined),
  // Every page of the brain waits for this read on the way in: the
  // skeleton is the page the address names, keeping the same top room.
  pendingComponent: BrainPending,
  component: BrainLayout,
});
