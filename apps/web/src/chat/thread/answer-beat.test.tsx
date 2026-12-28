// @vitest-environment happy-dom
import { Message, MessageResponse } from "@grasp-os/ui/components/message";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

// An answer's words come one after another, by the page's frames: at a
// reading pace while those come quickly, and never far behind where they
// come slowly (a busy computer, a page out of sight), as an answer that
// falls behind reads as one cut off.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const words = Array.from({ length: 60 }, (_, at) => `word${at}`);

let root: Root | undefined;
let frames: FrameRequestCallback[] = [];

const shows = async (text: string, streaming: boolean) => {
  await act(async () => {
    root?.render(
      <Message status={streaming ? "streaming" : "done"}>
        <MessageResponse streaming={streaming}>{text}</MessageResponse>
      </Message>
    );
    await Promise.resolve();
  });
};

/** The page's next frame, `late` ms from now. */
const frame = async (late: number) => {
  const now = performance.now() + late;
  const due = frames;
  frames = [];
  await act(async () => {
    for (const run of due) {
      run(now);
    }
    await Promise.resolve();
  });
};

const out = () => document.body.textContent.match(/word\d+/gu)?.length ?? 0;

describe("the beat of an answer's words", () => {
  beforeEach(async () => {
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) =>
      frames.push(run)
    );
    vi.stubGlobal("cancelAnimationFrame", () => {
      frames = [];
    });
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await shows("", true);
    await shows(`${words.join(" ")}.`, false);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("lets a few words out in a quick frame", async () => {
    await frame(16);

    expect(out()).toBeGreaterThan(0);
    expect(out()).toBeLessThan(10);
  });

  it("lets out all that waited through a slow frame", async () => {
    await frame(1000);

    expect(out()).toBe(words.length);
  });
});
