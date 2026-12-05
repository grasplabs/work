// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vite-plus/test";

import { forgetAppAddresses, rememberAppAddress } from "./app-addresses.ts";

// Signing out has every App's address this browser opened forget what it
// kept, every App frame on the page unloaded first, all within one bound
// (app-addresses.ts). The way it could fail: the frames' unloading uses
// the whole bound, and an address that never answers then holds sign-out
// for ever, as an abort that came before it is never told again.

describe("forgetting the Apps' addresses at sign-out", () => {
  afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
  });

  it(
    "ends within its bound when an App frame never unloads and an address never answers",
    { timeout: 15_000 },
    async () => {
      rememberAppAddress("https://quiet.apps.example");
      // A frame of the page that loads nothing new, however it is sent.
      const stuck = document.createElement("iframe");
      Object.defineProperty(stuck, "src", {
        get: () => "",
        set: () => {},
      });
      document.body.append(stuck);

      // Its bound is five seconds of the browser's own clock, which no
      // test's fake timers stand still.
      await forgetAppAddresses();

      expect(localStorage.getItem("grasp.app-addresses")).toBeNull();
    }
  );
});
