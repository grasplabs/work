// @vitest-environment happy-dom
import { act, useEffect } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { useLastData, useAnswered, useSameRead } from "./load-from-core.tsx";
import type { Loaded } from "./load-from-core.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

type Read = Promise<Loaded<string>>;

const found = async (data: string): Read =>
  await Promise.resolve({ state: "ready", data });

const Settled = ({ read }: { read: Read }) => {
  const page = useAnswered(read);
  return page?.state === "ready" ? page.data : "nothing";
};

const LastReady = ({ read }: { read: Read }) => useLastData(read) ?? "nothing";

/** A read that found `steps`. */
const readOf = (...steps: string[]) =>
  ({ state: "ready", data: { steps } }) as const;

/** What it was given to show, each time it was another. */
const shownReads: unknown[] = [];

const Same = ({ read }: { read: Loaded<{ steps: string[] }> }) => {
  const same = useSameRead(read);
  useEffect(() => {
    shownReads.push(same);
  }, [same]);
  return same.state === "ready" ? same.data.steps.join(", ") : same.state;
};

describe("a page's read", () => {
  const box = document.createElement("div");
  let root = createRoot(box);

  afterEach(async () => {
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    root = createRoot(box);
    shownReads.length = 0;
  });

  /** What the page says with `shown` on it, the read it was given come in. */
  const says = async (shown: ReactNode, read?: Read) => {
    await act(async () => {
      root.render(shown);
      await read;
    });
    return box.textContent;
  };

  /** A read still on its way. */
  const underWay = Promise.withResolvers<Loaded<string>>().promise;

  it("is nothing while a newer one is on its way", async () => {
    const first = found("first");

    await expect(says(<Settled read={first} />, first)).resolves.toBe("first");
    await expect(says(<Settled read={underWay} />)).resolves.toBe("nothing");
  });

  it("is what was last found while a newer one is on its way, or failed", async () => {
    const first = found("first");
    const failed: Read = Promise.resolve({ state: "refused", message: "No." });
    const second = found("second");

    await expect(says(<LastReady read={underWay} />)).resolves.toBe("nothing");
    await expect(says(<LastReady read={first} />, first)).resolves.toBe(
      "first"
    );
    await expect(says(<LastReady read={underWay} />)).resolves.toBe("first");
    await expect(says(<LastReady read={failed} />, failed)).resolves.toBe(
      "first"
    );
    await expect(says(<LastReady read={second} />, second)).resolves.toBe(
      "second"
    );
  });

  it("is the one it was while a later one says the same, and the later one once it doesn't", async () => {
    const first = readOf("read", "send");
    const more = readOf("read", "send", "file");
    const back = readOf("read", "send");

    await says(<Same read={first} />);
    await says(<Same read={readOf("read", "send")} />);
    await expect(says(<Same read={more} />)).resolves.toBe("read, send, file");
    await expect(says(<Same read={{ state: "offline" }} />)).resolves.toBe(
      "offline"
    );
    await expect(says(<Same read={back} />)).resolves.toBe("read, send");
    const which = new Map<unknown, string>([
      [first, "first"],
      [more, "more"],
      [back, "back"],
    ]);
    expect(
      shownReads.map((read) => which.get(read) ?? "another")
    ).toStrictEqual(["first", "more", "another", "back"]);
  });
});
