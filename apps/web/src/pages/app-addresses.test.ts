// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { forgetAppAddresses, rememberAppAddress } from "./app-addresses.ts";

// Signing out has every App's address this browser opened forget what it
// kept, every App frame taken off the page first, all within one bound
// (app-addresses.ts). The ways it could fail: a frame of an App left on
// the page, holding what its address keeps open; and an address that
// never answers holding sign-out for ever.

describe("forgetting the Apps' addresses at sign-out", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
    localStorage.clear();
  });

  it("takes every App frame off the page, and ends within its bound when an address never answers", async () => {
    vi.useFakeTimers();
    rememberAppAddress("https://quiet.apps.example");
    const open = document.createElement("iframe");
    document.body.append(open);

    let ended = false;
    const forgetting = forgetAppAddresses().then(() => {
      ended = true;
    });
    await vi.advanceTimersByTimeAsync(4999);
    const endedEarly = ended;
    await vi.advanceTimersByTimeAsync(1);
    await forgetting;

    expect({
      endedEarly,
      onPage: open.isConnected,
      remembered: localStorage.getItem("grasp.app-addresses"),
    }).toStrictEqual({ endedEarly: false, onPage: false, remembered: null });
  });
});
