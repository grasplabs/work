// @vitest-environment happy-dom
import type { InterviewApi } from "@grasp-os/shared/interview-links";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { CoreConnection } from "../core-connection.ts";
import {
  closeVoice,
  farewell,
  isRefused,
  leaveInterview,
  openInterview,
  reachInterview,
} from "./api.ts";
import { freshProgress } from "./progress.ts";
import {
  askedNames,
  dropped,
  fakeInterview,
  reachFakeInterview,
} from "./test-interview.ts";

// How the page reaches core's interview over the tab's connection
// (api.ts): asked for once on a connection, asked again once asking
// failed, let go of as the page leaves it, nothing sent after; and its
// farewell, kept alive by the browser.

/** An interview that opens: what `open` answers is the test's to ignore. */
const opens: Partial<InterviewApi> = {
  open: async () => await Promise.reject(dropped()),
  save: async () => await Promise.resolve({ saved: true, version: 2 }),
  closeVoice: async () => {
    await Promise.resolve();
  },
};

/** A save as the page sends it, with `words` said in it. */
const saveOf = (words: string) => ({
  version: 1,
  progress: {
    ...freshProgress,
    lines: [{ from: "person" as const, text: words }],
  },
});

/** A link's secret, as an invitation carries it. */
const secret = "a".repeat(43);

describe("the page's way to core's interview", () => {
  afterEach(() => {
    leaveInterview();
    vi.unstubAllGlobals();
  });

  it("refuses every call once the page left the interview, sends nothing, and lets go of the interview it held", async () => {
    const { asked, released, farewells } = reachFakeInterview(opens);
    await openInterview();
    leaveInterview();
    await Promise.resolve();
    const after = await openInterview();
    await expect(closeVoice("pass")).resolves.toBeUndefined();
    farewell({ pass: "pass" });
    expect({
      after: isRefused(after) ? after.why : null,
      asked: askedNames(asked),
      released: released.count,
      farewells: farewells.length,
    }).toStrictEqual({
      after: "refused",
      asked: ["open"],
      released: 1,
      farewells: 0,
    });
  });

  it("asks core for the interview once on a connection, and again once asking for it failed", async () => {
    const { api } = fakeInterview(opens);
    let asks = 0;
    const coreApi = {
      interview: async () => {
        asks += 1;
        return asks === 1 ? await Promise.reject(dropped()) : api;
      },
    };
    const core = { api: async () => await Promise.resolve(coreApi) };
    // SAFETY: the page's interview calls reach only `api()` and its `interview`.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
    reachInterview(core as unknown as CoreConnection);
    const first = await openInterview();
    await openInterview();
    await openInterview();
    expect({
      first: isRefused(first) ? first.why : null,
      asks,
    }).toStrictEqual({ first: "offline", asks: 2 });
  });

  it("sends its farewell at once, kept alive, with the link's secret where it alone opens the interview; one too long to keep alive over the connection", async () => {
    const { asked, farewells } = reachFakeInterview(opens, secret);
    farewell({ pass: "pass", save: saveOf("Short.") });
    const atOnce = farewells.length;
    farewell({ save: saveOf("Long. ".repeat(12_000)) });
    await vi.waitFor(() => {
      if (asked.length < 3) {
        throw new Error("not all asked yet");
      }
    });
    expect({
      atOnce,
      farewells: farewells.map(({ leave, keepalive }) => [
        leave.link,
        leave.pass,
        keepalive,
      ]),
      asked: askedNames(asked).toSorted(),
    }).toStrictEqual({
      atOnce: 1,
      farewells: [[secret, "pass", true]],
      asked: ["closeVoice", "save", "save"],
    });
  });
});
