import { describe, expect, it } from "vite-plus/test";

import {
  noTabs,
  withTabClosed,
  withTabLeft,
  withTabOpened,
} from "./workspace-tabs.ts";
import type { WorkspaceTab, WorkspaceTabsState } from "./workspace-tabs.ts";

// The files open in the Artifact workspace as tabs: one per file, the one
// opened in front; left open as its workspace goes; closed, the one beside
// it in front, or none after the last.

const tab = (id: string, title = id): WorkspaceTab => ({
  id,
  kind: "source",
  title,
  routeTo: `/brain/sources?id=${id}`,
  shelf: "/brain/sources",
});

/** `ids` opened one after another. */
const opened = (...ids: string[]): WorkspaceTabsState => {
  let state = noTabs;
  for (const id of ids) {
    state = withTabOpened(state, tab(id));
  }
  return state;
};

/** What a state shows: its tabs by id and title, and the one in front. */
const shown = (state: WorkspaceTabsState) => ({
  tabs: state.tabs.map(({ id, title }) => `${id}:${title}`),
  front: state.activeTabId,
});

describe(withTabOpened, () => {
  it("keeps one tab per file, in the order opened, the one opened last in front", () => {
    const again = withTabOpened(opened("a", "b"), tab("a", "Renamed"));

    expect(shown(again)).toStrictEqual({
      tabs: ["a:Renamed", "b:b"],
      front: "a",
    });
  });

  it("changes nothing when the tab in front is opened as it is", () => {
    const state = opened("a");

    expect(withTabOpened(state, tab("a"))).toBe(state);
  });
});

describe(withTabLeft, () => {
  it("keeps the tabs open as the workspace goes, none in front", () => {
    expect(shown(withTabLeft(opened("a", "b"), "b"))).toStrictEqual({
      tabs: ["a:a", "b:b"],
      front: undefined,
    });
  });
});

describe(withTabClosed, () => {
  it("brings the tab after the one closed to the front, else the one before it", () => {
    const middle = withTabClosed(
      withTabOpened(opened("a", "b", "c"), tab("b")),
      "b"
    );
    const last = withTabClosed(opened("a", "b", "c"), "c");

    expect({
      middle: { ...shown(middle.state), next: middle.next?.id },
      last: { ...shown(last.state), next: last.next?.id },
    }).toStrictEqual({
      middle: { tabs: ["a:a", "c:c"], front: "c", next: "c" },
      last: { tabs: ["a:a", "b:b"], front: "b", next: "b" },
    });
  });

  it("goes nowhere when the tab closed isn't in front, or was the last", () => {
    const behind = withTabClosed(opened("a", "b"), "a");
    const alone = withTabClosed(opened("a"), "a");

    expect({
      behind: { ...shown(behind.state), next: behind.next },
      alone: { ...shown(alone.state), next: alone.next },
    }).toStrictEqual({
      behind: { tabs: ["b:b"], front: "b", next: undefined },
      alone: { tabs: [], front: undefined, next: undefined },
    });
  });
});
