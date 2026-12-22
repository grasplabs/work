// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  closeChat,
  openChat,
  useCanvasFirst,
  useChatLayout,
  useStudioChat,
} from "./chat-layout.ts";

// Where a workflow's chat stands as its page opens: beside the canvas where
// both have room, and out of its way where they don't, however the chat was
// left elsewhere; then as the person has it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** A workflow's page in a `narrow` window, opened for a chat with `keep`. */
const Page = ({ narrow, keep }: { narrow: boolean; keep: boolean }) => {
  useStudioChat(!narrow);
  useCanvasFirst(narrow, keep);
  return <p>{useChatLayout().open ? "open" : "closed"}</p>;
};

/** Shows the page, and says whether its chat is open. */
const shown = (narrow: boolean, keep = false): string | undefined => {
  act(() => {
    if (root === undefined) {
      const host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
    }
    root.render(<Page keep={keep} narrow={narrow} />);
  });
  return document.querySelector("p")?.textContent;
};

const leave = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

describe("a workflow's chat as its page opens", () => {
  afterEach(() => {
    leave();
    closeChat();
  });

  it("stands beside the canvas where there is room, and leaves the canvas clear where there isn't", () => {
    const wide = shown(false);
    const narrowed = shown(true);
    leave();
    // Left open on another page.
    openChat();
    const entered = shown(true);

    expect({ wide, narrowed, entered }).toStrictEqual({
      wide: "open",
      narrowed: "closed",
      entered: "closed",
    });
  });

  it("stays open in a narrow window once the person opens it, and where the page was opened for a chat", () => {
    shown(true);
    act(() => {
      openChat();
    });
    const opened = shown(true);
    leave();

    expect({ opened, linked: shown(true, true) }).toStrictEqual({
      opened: "open",
      linked: "open",
    });
  });
});
