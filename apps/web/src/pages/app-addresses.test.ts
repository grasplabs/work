// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vite-plus/test";

import { forgetAppAddresses, rememberAppAddress } from "./app-addresses.ts";

// Signing out has every App's address this browser opened forget what it
// kept, every App frame taken off the page first, all within one bound
// (app-addresses.ts). The ways it could fail: a frame of an App left on
// the page, holding what its address keeps open; and an address that
// never answers holding sign-out for ever.

describe("forgetting the Apps' addresses at sign-out", () => {
  afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
  });

  it(
    "takes every App frame off the page, and ends within its bound when an address never answers",
    { timeout: 15_000 },
    async () => {
      rememberAppAddress("https://quiet.apps.example");
      const open = document.createElement("iframe");
      document.body.append(open);

      // Its bound is five seconds of the browser's own clock, which no
      // test's fake timers stand still.
      await forgetAppAddresses();

      expect({
        onPage: open.isConnected,
        remembered: localStorage.getItem("grasp.app-addresses"),
      }).toStrictEqual({ onPage: false, remembered: null });
    }
  );
});
