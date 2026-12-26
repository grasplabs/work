// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { closeBanner, forgetClosedBanners } from "./closed-banners.ts";

// The banners closed in this browser: what it keeps of them, and when it
// refuses to.

/** The causes the browser keeps. */
const kept = (): unknown =>
  JSON.parse(localStorage.getItem("grasp.banners.closed") ?? "[]");

describe("closed banners", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    forgetClosedBanners();
  });

  it("keeps every banner closed while the browser had no room for the first", () => {
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("No room", "QuotaExceededError");
      });
    closeBanner("no-key");
    full.mockRestore();
    closeBanner("no-credit");

    expect(kept()).toStrictEqual(["no-key", "no-credit"]);
  });

  it("adds to what another tab closed meanwhile", () => {
    closeBanner("no-key");
    localStorage.setItem(
      "grasp.banners.closed",
      JSON.stringify(["no-key", "elsewhere"])
    );
    closeBanner("no-credit");

    expect(kept()).toStrictEqual(["no-key", "elsewhere", "no-credit"]);
  });
});
