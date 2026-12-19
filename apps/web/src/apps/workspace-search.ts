import { useMatch } from "@tanstack/react-router";
import { createContext, use } from "react";

import { settingsSectionOf } from "./settings-sections.ts";
import type { AppSettingsSection } from "./settings-sections.ts";

// What `/apps/<id>`'s own address asks of an App's workspace. Kept apart
// from `_shell.apps.$app.tsx` so the workspace, its preview controls and
// its sidebar section all read the same parsed search and ignore every
// search key under `/apps/<id>/pages…`, where the search belongs to the
// App itself (pages/app-address.ts).

/** The workspace views named in `/apps/<id>`'s search (`preview` is the default). */
type SearchWorkspaceView = "code" | "data" | "settings";

/** The non-desktop preview widths named in `/apps/<id>`'s search. */
type SearchPreviewWidth = "tablet" | "phone";

/** What `/apps/<id>`'s address asks of the workspace. */
export interface AppSearch {
  view?: SearchWorkspaceView | undefined;
  section?: AppSettingsSection | undefined;
  chat?: string | undefined;
  env?: "draft" | "live" | undefined;
  point?: number | undefined;
  version?: number | undefined;
  width?: SearchPreviewWidth | undefined;
}

/** Switching versions keeps the view and preview width, leaving History and any chat handoff. */
export const versionSearch = (
  { view, width }: AppSearch,
  version: "draft" | "live"
): AppSearch => ({ view, width, env: version });

/** What the workspace reads under `pages/`: nothing. */
export const noSearch: AppSearch = {};

/** A view other than the preview named in an address; anything else is the preview. */
const viewOf = (value: unknown): SearchWorkspaceView | undefined =>
  value === "code" || value === "data" || value === "settings"
    ? value
    : undefined;

/** A whole number from an address: a checkpoint's or a version's. */
const whole = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;

/** A non-desktop preview width named in an address. */
const widthOf = (value: unknown): SearchPreviewWidth | undefined =>
  value === "tablet" || value === "phone" ? value : undefined;

/**
 * Parses the workspace's own search keys, turning any invalid or absent
 * value into `undefined`.
 */
export const parseWorkspaceSearch = (
  search: Readonly<Record<string, unknown>> | AppSearch
): AppSearch => ({
  view: viewOf(search.view),
  section: settingsSectionOf(search.section),
  // A chat to carry on beside the App: the App's own only where core says
  // it is about the App (chat/chat-subject.ts `useHandedOver`).
  chat: typeof search.chat === "string" ? search.chat : undefined,
  // The live App or the draft, in Preview, Code and Data; without one, the
  // one the App opens on (`OpensOn`).
  env: search.env === "live" || search.env === "draft" ? search.env : undefined,
  // A checkpoint of the draft, or a version, the preview shows read-only
  // (History's Preview).
  point: whole(search.point),
  version: whole(search.version),
  // How wide the preview is drawn (preview-controls.tsx): a desktop's
  // unless it names another.
  width: widthOf(search.width),
});

/**
 * `validateSearch` for `/_shell/apps/$app`. Omits invalid or absent keys
 * rather than setting them to `undefined`: TanStack Router runs parent
 * `validateSearch` on `/_shell/apps/$app/pages/$` too and merges its
 * return value over the location's search, so returning `key: undefined`
 * would strip the App's own search keys (e.g. `?view=kanban`) from the
 * address before the App ever saw them. Readers go through
 * `workspaceSearch`, which re-parses the keys and ignores all of them
 * under `pages/`.
 */
export const validateWorkspaceSearch = (
  search: Readonly<Record<string, unknown>>
): AppSearch => {
  const parsed = parseWorkspaceSearch(search);
  const valid: AppSearch = {};
  if (parsed.view !== undefined) {
    valid.view = parsed.view;
  }
  if (parsed.section !== undefined) {
    valid.section = parsed.section;
  }
  if (parsed.chat !== undefined) {
    valid.chat = parsed.chat;
  }
  if (parsed.env !== undefined) {
    valid.env = parsed.env;
  }
  if (parsed.point !== undefined) {
    valid.point = parsed.point;
  }
  if (parsed.version !== undefined) {
    valid.version = parsed.version;
  }
  if (parsed.width !== undefined) {
    valid.width = parsed.width;
  }
  return valid;
};

/**
 * What the address asks of the workspace: only at the App's own
 * `/apps/<id>`. Under `pages/` (where TanStack puts `_splat` on the
 * parent match's params), the search is the App's (pages/app-address.ts),
 * so a link into the App never opens the workspace in another view,
 * version, width or chat.
 */
export const workspaceSearch = ({
  params,
  search,
}: {
  params: { app: string };
  search: AppSearch | Readonly<Record<string, unknown>>;
}): AppSearch => ("_splat" in params ? noSearch : parseWorkspaceSearch(search));

/**
 * Which version the App opened on, where the address names none: the live
 * App, or the draft while it has changes or nothing is live. Decided as the
 * person comes to it, and kept while they stay: no change of the draft
 * turns the page under them.
 */
export const OpensOn = createContext<"draft" | "live">("draft");

/** What `/apps/<id>`'s address currently asks of the workspace. */
export const useWorkspaceSearch = (): AppSearch =>
  useMatch({
    from: "/_shell/apps/$app",
    shouldThrow: false,
    select: workspaceSearch,
  }) ?? noSearch;

/** Which version of the App the workspace shows now. */
export const useShownEnv = (): "draft" | "live" => {
  const opensOn = use(OpensOn);
  return useWorkspaceSearch().env ?? opensOn;
};
