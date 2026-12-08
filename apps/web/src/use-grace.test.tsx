// @vitest-environment happy-dom
import { Activity, act, useState } from "react";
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

import { useGrace } from "./use-grace.ts";

// A confirmed change that waits a few seconds with Undo, as pausing a
// workflow and answering in Today do: what could go wrong is a confirmed
// change lost because the page went in those seconds, sent twice, or
// sent after Undo. Each way it can go (its last second, Undo, a reload
// asked about, a page hidden, the card gone) takes it once, at once, as
// it happens, never waiting for the page to draw it: Undo pressed as its
// last second runs out wins, a reload the person stays on sends it once,
// and a card hidden and shown again sends it once.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const seconds = 5;

/** A confirmed answer held with Undo, recording what was sent and how. */
const Held = ({ sent }: { sent: string[] }) => {
  const { held, hold, undo } = useGrace<string>({
    seconds,
    go: (value) => {
      sent.push(`went ${value}`);
    },
    goOnLeave: (value) => {
      sent.push(`went on leaving ${value}`);
    },
  });
  return held === null ? (
    <button
      onClick={() => {
        hold("approved");
      }}
      type="button"
    >
      Approve
    </button>
  ) : (
    <button onClick={undo} type="button">
      Undo {held.left}
    </button>
  );
};

/** `Held` on a card that can be put out of sight and back, as React keeps one (`Activity`). */
const Hideable = ({ sent }: { sent: string[] }) => {
  const [visible, setVisible] = useState(true);
  return (
    <>
      <button
        onClick={() => {
          setVisible(!visible);
        }}
        type="button"
      >
        {visible ? "Hide" : "Show"}
      </button>
      <Activity mode={visible ? "visible" : "hidden"}>
        <Held sent={sent} />
      </Activity>
    </>
  );
};

let root: Root | undefined;

const shown = async (sent: string[]): Promise<void> => {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<Hideable sent={sent} />);
    await Promise.resolve();
  });
};

/** The button whose words start with `label`. */
const button = (label: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find((element) =>
    element.textContent.startsWith(label)
  );
  if (found === undefined) {
    throw new Error(`No ${label} button.`);
  }
  return found;
};

const press = async (label: string): Promise<void> => {
  const found = button(label);
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
};

/** Waits `ms`, a second at a time, letting each second's render land. */
const waited = async (ms: number): Promise<void> => {
  for (let passed = 0; passed < ms; passed += 1000) {
    // oxlint-disable-next-line no-await-in-loop -- each second follows the last
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }
};

const hasUndo = (): boolean =>
  [...document.querySelectorAll("button")].some((element) =>
    element.textContent.startsWith("Undo")
  );

const left = async (): Promise<void> => {
  await act(async () => {
    root?.unmount();
    await Promise.resolve();
  });
  root = undefined;
};

describe("a change held with Undo", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(async () => {
    await left();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("goes once its seconds are over, and only once", async () => {
    const sent: string[] = [];
    await shown(sent);
    await press("Approve");
    await waited((seconds - 1) * 1000);
    expect(sent).toStrictEqual([]);
    await waited(1000);
    await left();
    expect(sent).toStrictEqual(["went approved"]);
  });

  it("goes at once when the page goes in those seconds, as it was confirmed", async () => {
    const sent: string[] = [];
    await shown(sent);
    await press("Approve");
    await waited(2000);
    await left();
    await waited(seconds * 1000);
    expect(sent).toStrictEqual(["went on leaving approved"]);
  });

  it("goes at once when the tab is reloaded or closed, and has the browser ask first", async () => {
    const sent: string[] = [];
    await shown(sent);
    await press("Approve");
    await waited(1000);
    const unload = new Event("beforeunload", { cancelable: true });
    await act(async () => {
      dispatchEvent(unload);
      await Promise.resolve();
    });
    // The page stays, if the person does: the change is no longer held.
    await waited(seconds * 1000);
    await left();
    expect({ sent, asked: unload.defaultPrevented }).toStrictEqual({
      sent: ["went approved"],
      asked: true,
    });
  });

  it("goes at once when the page is hidden on its way out with no question asked", async () => {
    const sent: string[] = [];
    await shown(sent);
    await press("Approve");
    await act(async () => {
      dispatchEvent(new Event("pagehide"));
      await Promise.resolve();
    });
    await waited(seconds * 1000);
    await left();
    expect(sent).toStrictEqual(["went on leaving approved"]);
  });

  it("asks nothing of the browser when nothing is held", async () => {
    const sent: string[] = [];
    await shown(sent);
    const unload = new Event("beforeunload", { cancelable: true });
    await act(async () => {
      dispatchEvent(unload);
      dispatchEvent(new Event("pagehide"));
      await Promise.resolve();
    });
    expect({ sent, asked: unload.defaultPrevented }).toStrictEqual({
      sent: [],
      asked: false,
    });
  });

  it("never goes once taken back, whether the page stays or goes", async () => {
    const sent: string[] = [];
    await shown(sent);
    await press("Approve");
    await waited(1000);
    await press("Undo");
    await waited(seconds * 1000);
    await left();
    expect(sent).toStrictEqual([]);
  });

  it("sends nothing when Undo is pressed as its last second runs out, before the page has drawn it", async () => {
    const sent: string[] = [];
    await shown(sent);
    await press("Approve");
    await waited((seconds - 1) * 1000);
    await act(async () => {
      button("Undo").click();
      // The last second ends before the page draws the Undo.
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    await waited(seconds * 1000);
    await left();
    expect(sent).toStrictEqual([]);
  });

  it("sends once when the tab asks before a reload in its last second and the person stays", async () => {
    const sent: string[] = [];
    await shown(sent);
    await press("Approve");
    await waited((seconds - 1) * 1000);
    await act(async () => {
      dispatchEvent(new Event("beforeunload", { cancelable: true }));
      // They stay: the last second ends before the page draws again.
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    await waited(seconds * 1000);
    await left();
    expect(sent).toStrictEqual(["went approved"]);
  });

  it("sends once when its card goes in those seconds, even when the card comes back", async () => {
    const sent: string[] = [];
    await shown(sent);
    await press("Approve");
    await waited(2000);
    await press("Hide");
    await press("Show");
    await waited(seconds * 1000);
    await left();
    expect({ sent, undo: hasUndo() }).toStrictEqual({
      sent: ["went on leaving approved"],
      undo: false,
    });
  });
});
