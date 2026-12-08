// @vitest-environment happy-dom
import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { WorkflowView } from "./page-search.ts";
import { useSetUp } from "./set-up.ts";
import type { SetUpChat } from "./set-up.ts";

// Where a new workflow's set-up stands as its page shows it, while its
// builder moves between its views: Grasp's chat about it is docked beside
// the canvas alone, so it says nothing on Runs and tests or in Settings.
// Those show as they always do, and the set-up is where the chat last left
// it on the canvas: going to Settings and back while the agent works never
// makes it fail, and a set-up that failed keeps General in reach.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** A workflow Build it just made, with no version and no draft that passed. */
const fresh: WorkflowResource = {
  id: "wf-invoices",
  namespace: "acme",
  name: "invoices",
  title: "Invoices",
  owner: "ada",
  currentVersion: null,
  role: "builder",
  process: null,
  paused: false,
  createdAt: "2026-12-01T09:00:00.000Z",
};

/** The chat docked on the canvas, current, its agent at work. */
const working: SetUpChat = { heard: true, busy: true, built: false };

/** The chat docked on the canvas, current, its agent's turn over without a draft that passed. */
const ended: SetUpChat = { heard: true, busy: false, built: true };

/** The chat not docked (another view), or docked but not yet current. */
const unheard: SetUpChat = { heard: false, busy: false, built: false };

const Page = ({ chat, view }: { chat: SetUpChat; view?: WorkflowView }) => (
  <p>{useSetUp(fresh, undefined, chat, view)}</p>
);

/** What the page shows, once it rendered `chat` on `view`. */
const shows = (chat: SetUpChat, view?: WorkflowView): string => {
  act(() => {
    if (root === undefined) {
      const host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
    }
    root.render(<Page chat={chat} view={view} />);
  });
  return document.querySelector("p")?.textContent ?? "";
};

describe("a new workflow's set-up, across its views", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("shows Settings and Runs while the agent works, and finds the canvas still setting up on the way back", () => {
    const steps = [
      shows(working),
      // Settings from the sidebar: the chat undocks.
      shows(unheard, "settings"),
      shows(unheard, "runs"),
      // Back on the canvas, before the docked chat is current again.
      shows(unheard),
      shows(working),
    ];

    expect(steps).toStrictEqual([
      "setting-up",
      "ready",
      "ready",
      "setting-up",
      "setting-up",
    ]);
  });

  it("says it failed on the canvas once the agent's turn ended, and keeps Settings in reach", () => {
    const steps = [
      shows(working),
      shows(ended),
      shows(unheard, "settings"),
      shows(unheard),
    ];

    expect(steps).toStrictEqual(["setting-up", "failed", "ready", "failed"]);
  });
});
