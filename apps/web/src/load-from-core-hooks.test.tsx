// @vitest-environment happy-dom
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { useLastReady, useSettled } from "./load-from-core.tsx";
import type { Loaded } from "./load-from-core.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

type Read = Promise<Loaded<string>>;

const found = async (data: string): Read =>
  await Promise.resolve({ state: "ready", data });

const Settled = ({ read }: { read: Read }) => {
  const page = useSettled(read);
  return page?.state === "ready" ? page.data : "nothing";
};

const LastReady = ({ read }: { read: Read }) => useLastReady(read) ?? "nothing";

describe("a page's read", () => {
  const box = document.createElement("div");
  let root = createRoot(box);

  afterEach(async () => {
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    root = createRoot(box);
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
});
