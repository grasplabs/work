// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vite-plus/test";

import {
  act,
  answeredAdmin,
  FailedError,
  gridRow,
  openAdmin,
  sectionReads,
  settle,
} from "../../test/app.tsx";
import type { Call } from "../../test/app.tsx";

// What the browser shows around every page, now that it renders the admin
// alone: while the admin's own records come, an address no page has, an
// organization the admin doesn't know, and a page that fails, which is
// also reported to the Worker's logs.

/** An answer that fails while `failing()` says so, and is `value` after. */
const failingWhile =
  (failing: () => boolean, value: unknown) => (): unknown => {
    if (failing()) {
      throw new FailedError();
    }
    return value;
  };

/** How many times the page called `fn`. */
const callsOf = (calls: readonly Call[], fn: string): number =>
  calls.filter((call) => call.fn === fn).length;

/** The button whose words are `name`. */
const buttonNamed = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === name
  );

/** An answer that never comes. */
const never = async (): Promise<never> =>
  // oxlint-disable-next-line promise/avoid-new -- a read that never answers
  await new Promise<never>(() => {
    // Never settled.
  });

describe("the admin's frame in the browser", () => {
  it("shows the frame as skeletons, announced as loading, until its records come", async () => {
    const { container } = await openAdmin(
      "/",
      { fetchClientGrid: never },
      { rest: false }
    );

    const loading = container.querySelector('output[aria-busy="true"]');
    expect({
      loading: loading?.getAttribute("aria-label"),
      brand: container.querySelector('[aria-label="Grasp admin"]') !== null,
    }).toStrictEqual({ loading: "Loading…", brand: true });
  });

  it("says an address no page has isn't there, in the frame with the way back", async () => {
    const { main, text } = await openAdmin("/no-such-page", {
      fetchClientGrid: [gridRow()],
    });

    expect({
      title: main().includes("This page is not here"),
      says: main().includes("There's no such page."),
      back: main().includes("Back to the admin"),
      sidebar: text().includes("Organizations"),
    }).toStrictEqual({ title: true, says: true, back: true, sidebar: true });
  });

  it("says an organization the admin doesn't know isn't there", async () => {
    const { main } = await openAdmin("/organizations/nobody", {
      fetchClientGrid: [gridRow()],
      fetchClientAdmin: null,
    });

    expect(main()).toContain("This page is not here");
  });

  it("draws the frame when the organizations and staff can't be read: the sidebar says so, the page under it shows, and Try again reads them again", async () => {
    let failing = true;
    const { main, text } = await openAdmin("/platform/offboarded", {
      fetchClientGrid: failingWhile(() => failing, [gridRow()]),
      fetchStaff: failingWhile(() => failing, { name: "Sam Staff" }),
      fetchOffboardedClients: [],
    });
    const unread = {
      said: text().includes("Couldn’t load"),
      page: main().includes("Offboarded"),
      frameFailed: text().includes("The admin couldn’t be read"),
      staff: text().includes("Grasp staff"),
    };

    failing = false;
    await act(() => {
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Try again"]')
        ?.click();
    });
    await settle();

    expect({
      unread,
      read: {
        organization: text().includes("Acme"),
        staff: text().includes("Sam Staff"),
        said: text().includes("Couldn’t load"),
      },
    }).toStrictEqual({
      unread: { said: true, page: true, frameFailed: false, staff: true },
      read: {
        organization: true,
        staff: true,
        said: false,
      },
    });
  });

  it("opens an organization's page while the frame couldn't read the organizations, reading them itself", async () => {
    let grids = 0;
    const acme = gridRow();
    const { main } = await openAdmin("/organizations/acme", {
      ...sectionReads,
      fetchClientGrid: () => {
        grids += 1;
        if (grids === 1) {
          throw new FailedError();
        }
        return [acme];
      },
      fetchClientAdmin: answeredAdmin({ client: acme }),
    });

    expect({
      grids,
      shown: main().includes("Acme"),
      notFound: main().includes("This page is not here"),
    }).toStrictEqual({ grids: 2, shown: true, notFound: false });
  });

  it("reads again only the route that failed on Try again, never the frame, and shows it once its read is in", async () => {
    let failing = true;
    const { calls, main } = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: failingWhile(() => failing, []),
    });
    const failed = main().includes("This page didn’t load");
    const before = {
      grid: callsOf(calls, "fetchClientGrid"),
      staff: callsOf(calls, "fetchStaff"),
    };

    failing = false;
    await act(() => {
      buttonNamed("Try again")?.click();
    });
    await settle();

    expect({
      failed,
      shown: main().includes("No offboarded organizations"),
      stillFailed: main().includes("This page didn’t load"),
      frameReadAgain:
        callsOf(calls, "fetchClientGrid") > before.grid ||
        callsOf(calls, "fetchStaff") > before.staff,
    }).toStrictEqual({
      failed: true,
      shown: true,
      stillFailed: false,
      frameReadAgain: false,
    });
  });

  it("reports a page that failed to the Worker with its route's pattern, never its address, once", async () => {
    const { calls, main } = await openAdmin("/platform/releases", {
      fetchReleases: () => {
        throw new FailedError();
      },
    });
    await settle();

    const reports = calls.filter(({ fn }) => fn === "reportPageErrorFn");
    expect({
      shown: main().includes("This page didn’t load"),
      reports: reports.map(({ data }) => data),
    }).toStrictEqual({
      shown: true,
      reports: [
        expect.objectContaining({
          kind: "render",
          route: "/platform/releases/",
        }),
      ],
    });
  });
});

/** Throws `message` where nothing catches it, as the browser reports it to the page, `times` times. */
const throwUncaught = async (message: string, times: number) => {
  const error = new Error(message);
  for (let time = 0; time < times; time += 1) {
    window.dispatchEvent(new ErrorEvent("error", { error }));
    // oxlint-disable-next-line no-await-in-loop -- each report answered before the next comes
    await settle();
  }
};

describe("the page's error reports", () => {
  it("sends an error the Worker refused as past its limit no second time within the minute", async () => {
    // The minute has only begun, so it can't turn while the test runs.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T07:30:00.000Z"));
    const { calls } = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [],
      reportPageErrorFn: { logged: false },
    });

    await throwUncaught("refused while past the limit", 3);

    expect(calls.filter(({ fn }) => fn === "reportPageErrorFn")).toHaveLength(
      1
    );
  });

  it("sends an error again when its report wasn't answered", async () => {
    const { calls } = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [],
      reportPageErrorFn: () => {
        throw new FailedError();
      },
    });

    await throwUncaught("not answered", 2);

    expect(calls.filter(({ fn }) => fn === "reportPageErrorFn")).toHaveLength(
      2
    );
  });
});
