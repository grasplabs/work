// @vitest-environment happy-dom
import { retentionDays } from "@grasp-os/shared/deployer/hosting";
import type { OffboardedClient } from "@grasp-os/shared/deployer/hosting";
import type { Readiness } from "@grasp-os/shared/deployer/platform";
import type {
  ChangePreview,
  ChannelProgress,
} from "@grasp-os/shared/deployer/rollout";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  act,
  FailedError,
  gridRow,
  openAdmin,
  settle,
  until,
} from "../../test/app.tsx";
import type { Answers } from "../../test/app.tsx";
import { FakeLiveSocket } from "../../test/live-socket.ts";
import type { LiveStatus } from "../clients/org-live.ts";
import type { PlatformSpend } from "./platform-spend-sums.ts";

// Platform's pages and Home's banner as the browser shows them from what
// the Worker answers (test/readiness.test.ts, test/client-hosting.test.ts
// and test/release-pages.test.ts: what it reads of them).

/** Nothing set up yet: no release imported, the deployer reaching nothing. */
const blocked: Readiness = {
  checks: [
    {
      id: "release",
      title: "A release",
      required: true,
      status: "blocked",
      words:
        "No release is imported yet. CI publishes one for every merge to main, and the admin imports it within a minute or two.",
    },
  ],
  blocking: 1,
  importFailures: 0,
};

/** The clock the tests that show a time or a pace read it at: 30 November 2026, 12:00 UTC. */
const fixedNow = new Date(Date.UTC(2026, 10, 30, 12, 0));

const ready: Readiness = { checks: [], blocking: 0, importFailures: 0 };

/** What Platform reads, around `readiness`. */
const platformAnswers = (readiness: Readiness): Answers => ({
  fetchReadiness: readiness,
  fetchPlatform: { channels: [], history: [], events: [], importFailures: [] },
  fetchPlatformSpend: null,
});

/** The figure labelled `label`, as its words read: label, value, then how it moved. */
const figureOf = (root: Element, label: string): string =>
  [...root.querySelectorAll('[data-slot="stat"]')]
    .map((stat) => stat.textContent ?? "")
    .find((words) => words.startsWith(label)) ?? "";

/** The page's part headings, in order. */
const headings = (root: Element): string[] =>
  [...root.querySelectorAll("main h2")].map((each) => each.textContent ?? "");

/** What an account answered live: its core reached and its version in sync, unless they say. */
const liveOf = (
  reach: LiveStatus["reach"] = "reachable",
  drift: LiveStatus["drift"] = "in_sync"
): LiveStatus => ({
  drift,
  sharedSecretsCurrent: true,
  reach,
  onboarding: null,
});

/** The rows of the list headed `id`, as their words read: its hairlines left out. */
const rowsOf = (root: Element, id: string): string[] =>
  [...root.querySelectorAll(`ul[aria-labelledby="${id}"] > li`)]
    .map((row) => row.textContent ?? "")
    .filter((words) => words !== "");

/** Where the links in `root` go. */
const links = (root: Element): (string | null)[] =>
  [...root.querySelectorAll("a")].map((link) => link.getAttribute("href"));

/** The button named `name` (its words) in `root`. */
const buttonIn = (root: Element | Document, name: string) =>
  [...root.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === name
  );

/** The month `back` months before `now`'s, as the pages say it: "Nov 2026". */
const monthWords = (now: Date, back: number): string =>
  new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)
  ).toLocaleString("en", { month: "short", year: "numeric", timeZone: "UTC" });

/** An answer that never comes. */
const never = async (): Promise<never> =>
  // oxlint-disable-next-line promise/avoid-new -- a read that never answers
  await new Promise(() => {});

/** An offboarded client, a day ago, its days kept (`retentionDays`). */
const offboarded = (
  overrides: Partial<OffboardedClient> = {}
): OffboardedClient => {
  const offboardedAt = new Date(Date.now() - 86_400_000);
  return {
    clientId: "gone",
    name: "Gone",
    destinationId: "grasp-cloud-eu",
    offboardedAt,
    deletableFrom: new Date(
      offboardedAt.getTime() + retentionDays * 86_400_000
    ),
    deletable: false,
    remaining: 3,
    deleted: 0,
    wasLive: true,
    emptying: [],
    ...overrides,
  };
};

/** The Offboarded page's item for `name`, and its controls. */
const offboardedItem = (root: Element, name: string) => {
  const item = [...root.querySelectorAll("main li")].find((each) =>
    each.textContent?.includes(`(${name})`)
  );
  const button = [...(item?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent === "Delete resources"
  );
  const confirm = item?.querySelector('[role="checkbox"]');
  return {
    text: item?.textContent ?? "",
    deleteOff: button?.hasAttribute("disabled") ?? null,
    confirmOff:
      confirm === null || confirm === undefined
        ? null
        : confirm.hasAttribute("disabled") ||
          confirm.getAttribute("aria-disabled") === "true",
  };
};

/** Presses Take it back on the Offboarded page `page` shows. */
const takeBackOn = async (page: Awaited<ReturnType<typeof openAdmin>>) => {
  await act(() => {
    [...page.container.querySelectorAll<HTMLButtonElement>("main button")]
      .find((button) => button.textContent === "Restore organization")
      ?.click();
  });
  await settle();
};

describe("Home's banner and Platform's Readiness", () => {
  it("says on Home that Grasp can't onboard an organization yet while a required check blocks, and on Platform what stops it", async () => {
    const home = await openAdmin("/", { fetchReadiness: blocked });
    const banner = home
      .main()
      .includes("New workspaces blocked by 1 platform check.");
    const platform = await openAdmin("/platform", platformAnswers(blocked));

    expect({
      banner,
      panel: platform.main().includes("No release is imported yet."),
    }).toStrictEqual({ banner: true, panel: true });
  });

  it("counts a release that didn't import on Home's banner, and on Platform says which and why, first under what needs a look", async () => {
    const home = await openAdmin("/", {
      fetchReadiness: { ...ready, importFailures: 1 },
    });
    const banner = home.main().includes("1 release failed to import.");
    const platform = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatform: {
        channels: [],
        history: [],
        events: [],
        importFailures: [
          {
            releaseId: "26.11.952",
            failedAt: new Date(Date.UTC(2026, 10, 29, 7, 33)),
            nextAttemptAt: new Date(Date.UTC(2026, 10, 29, 7, 34)),
            why: "Its manifest is larger than the 1.9 MB a manifest may be.",
          },
          {
            releaseId: "26.11.951",
            failedAt: new Date(Date.UTC(2026, 10, 29, 7, 32)),
            nextAttemptAt: null,
            why: "Its manifest names another release.",
          },
        ],
      },
    });

    expect({
      banner,
      look: rowsOf(platform.container, "needs-a-look").slice(0, 2),
    }).toStrictEqual({
      banner: true,
      look: [
        "26.11.952 failed to importIts manifest is larger than the 1.9 MB a manifest may be. Next retry around 29 Nov 2026, 07:34 UTC.Import failed",
        "26.11.951 failed to importIts manifest names another release. Will not retry automatically.Import failed",
      ],
    });
  });

  it("says at a glance on Platform that onboarding is ready, with no Readiness lines once every one is", async () => {
    const { container } = await openAdmin("/platform", platformAnswers(ready));

    expect({
      figure: figureOf(container, "New workspaces"),
      lines: headings(container).includes("Readiness"),
    }).toStrictEqual({
      figure: "New workspacesReadyAll required checks passed",
      lines: false,
    });
  });

  it("shows no banner once nothing required blocks", async () => {
    const { main } = await openAdmin("/", { fetchReadiness: ready });

    expect(main()).not.toContain("New workspaces blocked");
  });

  it("counts beside Platform the companies that need a look", async () => {
    const { container } = await openAdmin("/", {
      fetchReadiness: ready,
      fetchClientGrid: [
        gridRow({
          id: "laggard",
          name: "Laggard",
          setup: { state: "stopped" },
        }),
        gridRow({ id: "fineco", name: "Fineco" }),
      ],
    });

    expect(
      container.querySelector('[data-slot="sidebar"]')?.textContent
    ).toContain("1 company needs a look");
  });
});

/** What Grasp's own AI cost in `period`, all of it one model's. */
const monthOf = (period: string, micros: number) => ({
  period,
  micros,
  byFeature: [{ feature: null, micros }],
  byModel: [{ model: "anthropic/claude-sonnet-5-5", micros }],
});

/** What Grasp's own AI cost in November 2026 so far and in October: Acme near its limit, Cork not read. */
const novemberSpend: PlatformSpend = {
  thisMonth: monthOf("2026-11", 300_000_000),
  lastMonth: monthOf("2026-10", 200_000_000),
  byOrganization: [
    {
      clientId: "acme",
      name: "Acme",
      thisMonth: 190_000_000,
      lastMonth: 150_000_000,
      graspAi: { spent: 190_000_000, limit: 200_000_000 },
    },
    {
      clientId: "bolt",
      name: "Bolt",
      thisMonth: 110_000_000,
      lastMonth: 50_000_000,
      graspAi: { spent: 110_000_000, limit: 400_000_000 },
    },
  ],
  organizations: 3,
  unread: [{ clientId: "cork", name: "Cork" }],
};

/** Platform with `novemberSpend`, opened at `now`. */
const spendAt = async (now: Date) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const page = await openAdmin("/platform", {
    ...platformAnswers(ready),
    fetchPlatformSpend: novemberSpend,
  });
  await until(() => figureOf(page.container, "Near AI limit") !== "");
  return page;
};

describe("Platform's overview at a glance", () => {
  it("counts the cores that answer and the companies that need a look, once their accounts are read", async () => {
    const { container, main } = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchClientGrid: [
        gridRow({ id: "acme", name: "Acme" }),
        gridRow({ id: "bolt", name: "Bolt" }),
        gridRow({
          id: "cork",
          name: "Cork",
          pinnedReleaseId: "39.01.10",
          lastDeploy: {
            releaseId: "39.01.10",
            status: "failed",
            at: new Date(),
          },
        }),
        gridRow({ id: "dove", name: "Dove" }),
      ],
      fetchGridLive: {
        acme: liveOf(),
        // Its version read, its core not reached.
        bolt: liveOf("unreachable"),
        cork: liveOf(),
        // Its core reached, its version not read.
        dove: liveOf("reachable", "unknown"),
      },
    });
    await until(() => figureOf(container, "Cores reachable").includes(" of "));
    const listed = rowsOf(container, "needs-a-look");

    expect({
      cores: figureOf(container, "Cores reachable"),
      look: figureOf(container, "Needs attention"),
      listed: listed.map((row) => row.slice(0, 4)),
      bolt: listed[0]?.includes("Core unreachable.") ?? false,
      corkPinned: listed[1]?.includes("Stable · Pinned") ?? false,
      failed: main().includes("Last deploy failed (39.01.10)."),
    }).toStrictEqual({
      cores: "Cores reachable3 of 41 unreachable",
      look: "Needs attention31 failed deploy, 1 unreachable, and 1 status unavailable",
      listed: ["Bolt", "Cork", "Dove"],
      bolt: true,
      corkPinned: true,
      failed: true,
    });
  });

  it("waits to say whether anything needs a look until the accounts answer, and never says all is well when they couldn't be read", async () => {
    const answers = {
      ...platformAnswers(ready),
      fetchClientGrid: [gridRow({ id: "acme", name: "Acme" })],
    };
    const reading = await openAdmin(
      "/platform",
      // The accounts never answer while it is open.
      { ...answers, fetchGridLive: never },
      { rest: false }
    );
    await until(() => figureOf(reading.container, "Needs attention") !== "");
    const whileReading = {
      look: figureOf(reading.container, "Needs attention"),
      allWell: reading.main().includes("Nothing needs attention"),
    };
    const failed = await openAdmin("/platform", answers);

    expect({
      whileReading,
      look: figureOf(failed.container, "Needs attention"),
      allWell: failed.main().includes("Nothing needs attention"),
    }).toStrictEqual({
      whileReading: { look: "Needs attention", allWell: false },
      look: "Needs attention0Live status unavailable",
      allWell: false,
    });
  });

  it("lists the latest changes of a channel's release, set-backs marked, each opening the release it set, and folds the older ones under a line that counts them", async () => {
    const history = Array.from({ length: 8 }, (_, at) => ({
      channel: "stable" as const,
      releaseId: `39.01.${String(10 - at)}`,
      from: `39.01.${String(11 - at)}`,
      back: at % 2 === 1,
      actor: "staff@grasp.test",
      at: new Date(Date.now() - at * 60_000),
    }));
    const { container } = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatform: { channels: [], history, events: [], importFailures: [] },
    });
    const part =
      container.querySelector('section[aria-labelledby="changes"]') ??
      container;
    const listed = rowsOf(container, "changes");

    expect({
      first: listed.length,
      back: /^Stable rolled back to 39\.01\.9From 39\.01\.10 · staff@grasp\.test · .+ UTCRollback$/u.test(
        listed[1] ?? ""
      ),
      opens: links(part).slice(0, 2),
      folded: buttonIn(part, "2 older changes")?.getAttribute("aria-expanded"),
    }).toStrictEqual({
      first: 6,
      back: true,
      opens: ["/platform/releases/39.01.10", "/platform/releases/39.01.9"],
      folded: "false",
    });
  });

  it("sums what Grasp's own AI costs, with this month's pace and the organizations near their limit", async () => {
    const { container, main } = await spendAt(fixedNow);
    expect(main()).toContain(
      "Only organization requests count toward each monthly AI budget."
    );

    const acme = container.querySelector(
      '[aria-labelledby="spend-by-organization"] a[href="/organizations/acme/ai-use"]'
    );

    expect({
      acme: acme
        ?.closest("li")
        ?.textContent?.includes("Near limit: 95% of $200"),
      // Half a day before the month's end, at the pace of its first 29½ days, against last month in full.
      thisMonth: figureOf(container, "Nov 2026"),
      lastMonth: main().includes("$200.00"),
      near: figureOf(container, "Near AI limit"),
      leftOut: main().includes(
        "Read from 2 of 3 active organizations. Excluded because core is unreachable: Cork."
      ),
    }).toStrictEqual({
      acme: true,
      thisMonth: "Nov 2026 (UTC)$300.00On pace for $305, 53% above Oct 2026",
      lastMonth: true,
      near: "Near AI limit1of 2 with a limit",
      leftOut: true,
    });
  });

  it("says no pace for a month not three days old yet, only that it is what it cost so far", async () => {
    const { container } = await spendAt(new Date("2026-11-03T12:00:00.000Z"));

    expect(figureOf(container, "Nov 2026")).toBe(
      "Nov 2026 (UTC)$300.00Month to date"
    );
  });
});

describe("Platform when one of its reads fails", () => {
  it("shows every company that needs a look while the channels can't be read, saying so in their place, until Try again reads them", async () => {
    let failing = true;
    const { container } = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatform: () => {
        if (failing) {
          throw new FailedError();
        }
        return { channels: [], history: [], events: [], importFailures: [] };
      },
      fetchClientGrid: [
        gridRow({
          id: "cork",
          name: "Cork",
          lastDeploy: {
            releaseId: "39.01.10",
            status: "failed",
            at: new Date(),
          },
        }),
      ],
      fetchGridLive: { cork: liveOf() },
    });
    const part = (id: string) =>
      container.querySelector(`section[aria-labelledby="${id}"]`)
        ?.textContent ?? "";
    const unread = {
      upToDate: figureOf(container, "On channel release"),
      channels: part("channels").includes("This didn’t load"),
      changes: part("changes").includes("This didn’t load"),
      imports: part("needs-a-look").includes(
        "Could not check release import failures."
      ),
      looked: rowsOf(container, "needs-a-look").map((row) => row.slice(0, 4)),
    };

    failing = false;
    await act(() => {
      [
        ...(container
          .querySelector('section[aria-labelledby="channels"]')
          ?.querySelectorAll("button") ?? []),
      ]
        .find((button) => button.textContent?.trim() === "Try again")
        ?.click();
    });
    await settle();

    expect({
      unread,
      changes: part("changes").includes(
        "No releases have been assigned to a channel yet."
      ),
    }).toStrictEqual({
      unread: {
        upToDate: "On channel releaseUnavailableCould not load data",
        channels: true,
        changes: true,
        imports: true,
        looked: ["Cork"],
      },
      changes: true,
    });
  });
});

describe("Platform's channels following what changes", () => {
  it("reads the channels again, and only them, whenever the admin says something changed", async () => {
    const { calls } = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchChannels: [],
    });
    const count = (fn: string) => calls.filter((call) => call.fn === fn).length;
    await act(() => {
      FakeLiveSocket.opened.at(-1)?.open();
    });
    await settle();
    const before = {
      channels: count("fetchChannels"),
      page: count("fetchPlatform"),
    };

    await act(() => {
      FakeLiveSocket.opened.at(-1)?.tell("org:acme");
    });
    await settle();

    expect({
      channels: count("fetchChannels") - before.channels,
      page: count("fetchPlatform") - before.page,
    }).toStrictEqual({ channels: 1, page: 0 });
  });
});

describe("Grasp's own AI on Platform when its features cost nothing", () => {
  it("still says which organizations' own AI is near its limit", async () => {
    const now = new Date();
    const month = (back: number) => ({
      period: new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)
      )
        .toISOString()
        .slice(0, 7),
      micros: 0,
      byFeature: [],
      byModel: [],
    });
    const { container, main } = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatformSpend: {
        thisMonth: month(0),
        lastMonth: month(1),
        byOrganization: [
          {
            clientId: "acme",
            name: "Acme",
            thisMonth: 0,
            lastMonth: 0,
            graspAi: { spent: 190_000_000, limit: 200_000_000 },
          },
        ],
        organizations: 1,
        unread: [],
      } satisfies PlatformSpend,
    });
    await until(() => figureOf(container, "Near AI limit") !== "");

    expect({
      near: figureOf(container, "Near AI limit"),
      nothing: main().includes(
        "No spend on Grasp's AI keys this month or last."
      ),
      listed: rowsOf(container, "spend-by-organization"),
    }).toStrictEqual({
      near: "Near AI limit1of 1 with a limit",
      nothing: true,
      listed: [
        `Acme$0.00 in ${monthWords(now, 0)} · $0.00 in ${monthWords(now, 1)}Near limit: 95% of $200`,
      ],
    });
  });
});

describe("Platform's Offboarded and Releases", () => {
  it("offers deleting an offboarded client's resources only once its retention is over, saying from when", async () => {
    const early = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [offboarded()],
    });
    const waiting = offboardedItem(early.container, "gone");

    expect({
      deleteOff: waiting.deleteOff,
      confirm: waiting.confirmOff,
      from: waiting.text.includes("Deletion is available from"),
    }).toStrictEqual({ deleteOff: true, confirm: true, from: true });
  });

  it("asks only that no export was made once its retention is over, and says which bucket is still emptying", async () => {
    const due = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [
        offboarded({
          deletable: true,
          emptying: [
            {
              physicalName: "grasp-gone-files",
              emptyBy: new Date(Date.now() + 86_400_000),
            },
          ],
        }),
      ],
    });
    const item = offboardedItem(due.container, "gone");

    expect({
      confirm: item.confirmOff,
      waits: item.text.includes("Deletion is available from"),
      emptying: item.text.includes("grasp-gone-files still contains objects"),
    }).toStrictEqual({ confirm: false, waits: false, emptying: true });
  });

  it("offers taking an organization back while its retention runs, asks the deployer for it, and opens its Setup; not once its retention is over, nor once deleting it began, nor for one never live", async () => {
    const page = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [offboarded()],
      takeBackPlacedClientFn: { runId: "gone-p1", refused: null },
    });
    const offer = page
      .main()
      .includes("Restoring deploys this organization's current release");
    await takeBackOn(page);
    const opened = page.router.state.location.pathname;
    const asked = page.calls
      .filter(({ fn }) => fn === "takeBackPlacedClientFn")
      .map(({ data }) => data);
    const due = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [offboarded({ deletable: true })],
    });
    const dueOffer = due.main().includes("Restore organization");
    const begun = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [offboarded({ deleted: 2 })],
    });
    const begunShows = {
      offer: begun.main().includes("Restore organization"),
      says: offboardedItem(begun.container, "gone").text.includes(
        "Deletion in progress."
      ),
    };
    const neverLive = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [offboarded({ wasLive: false })],
    });
    const neverLiveOffer = neverLive.main().includes("Restore organization");

    expect({
      offer,
      asked,
      opened,
      due: dueOffer,
      neverLive: neverLiveOffer,
      begun: begunShows,
    }).toStrictEqual({
      offer: true,
      asked: [{ clientId: "gone" }],
      opened: "/organizations/gone/setup",
      due: false,
      neverLive: false,
      begun: { offer: false, says: true },
    });
  });

  it("says why taking an organization back was refused, the organization still listed", async () => {
    const page = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [offboarded()],
      takeBackPlacedClientFn: { runId: null, refused: "already_running" },
    });
    await takeBackOn(page);

    expect({
      said: page
        .main()
        .includes(
          "Something is working on the organization right now, such as deleting its data"
        ),
      listed: offboardedItem(page.container, "gone").text !== "",
    }).toStrictEqual({ said: true, listed: true });
  });

  it("says so when no organization is offboarded", async () => {
    const { main } = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [],
    });

    expect(main()).toContain("No offboarded organizations");
  });

  it("says a release that isn't one isn't there, asking the Worker nothing", async () => {
    const { main, calls } = await openAdmin("/platform/releases/not-a-release");

    expect({
      notHere: main().includes("This page is not here"),
      asked: calls.some(({ fn }) => fn === "fetchRelease"),
    }).toStrictEqual({ notHere: true, asked: false });
  });
});

/** Beta: on 39.01.09, three companies following it, two of them failed and its rollout halted, 39.01.10 to promote. */
const beta: ChannelProgress = {
  channel: "beta",
  releaseId: "39.01.09",
  notes: "",
  total: 3,
  upToDate: 1,
  following: 3,
  halted: true,
  waitsForAdmin: false,
  clients: [
    {
      id: "a",
      name: "Acme",
      state: "failed",
      running: null,
      windowOpensAt: null,
      place: null,
      late: null,
      held: false,
      step: null,
      since: null,
      reason: null,
      pinnedReleaseId: null,
      error: "deploy_failed",
      retrying: null,
    },
    {
      id: "b",
      name: "Bolt",
      state: "failed",
      running: null,
      windowOpensAt: null,
      place: null,
      late: null,
      held: false,
      step: null,
      since: null,
      reason: null,
      pinnedReleaseId: null,
      error: "deploy_failed",
      retrying: null,
    },
    {
      id: "c",
      name: "Cork",
      state: "up_to_date",
      running: "39.01.09",
      windowOpensAt: null,
      place: null,
      late: null,
      held: false,
      step: null,
      since: null,
      reason: null,
      pinnedReleaseId: null,
      error: null,
      retrying: null,
    },
  ],
  promotable: [{ releaseId: "39.01.10", back: false }],
  rollout: null,
  readAt: new Date(Date.UTC(2026, 10, 30, 12, 0)),
};

/** Platform with Beta, every move applied; what it sent, by function. `read` gives Beta as it is read again. */
const openPlatform = async (read = () => beta) => {
  const page = await openAdmin("/platform", {
    ...platformAnswers(ready),
    fetchPlatform: {
      channels: [beta],
      history: [],
      events: [],
      importFailures: [],
    },
    fetchChannels: () => [read()],
    promoteReleaseFn: { done: true, refused: null },
    resumeRolloutFn: { done: true, refused: null },
  });
  const sent = (fn: string) =>
    page.calls.filter((call) => call.fn === fn).map((call) => call.data);
  return { ...page, sent };
};

/** Presses `name` in what `root` gives, once it is there. */
const press = async (root: () => Element | Document, name: string) => {
  await until(() => buttonIn(root(), name) !== undefined);
  await act(() => {
    buttonIn(root(), name)?.click();
  });
  await settle();
};

/** The question, while it stands. */
const question = () => document.querySelector('[role="alertdialog"]');

/** Beta's part of the channels, named by its heading. */
const betaPanel = (root: Element) =>
  root.querySelector('section[aria-labelledby="channel-beta"]') ?? root;

/** Presses Escape where focus is. */
const escape = async () => {
  await act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
  });
  await settle();
};

describe("a channel whose release needs a newer admin", () => {
  it("says so in its badge and on each organization it holds, and says nothing of it once it doesn't", async () => {
    const [first] = beta.clients;
    if (first === undefined) {
      throw new Error("Beta has no organization");
    }
    const held = {
      ...first,
      state: "waiting" as const,
      error: null,
      retrying: "waits_for_admin" as const,
    };
    const shown = async (waitsForAdmin: boolean) => {
      const channel = {
        ...beta,
        halted: false,
        waitsForAdmin,
        clients: waitsForAdmin ? [held] : beta.clients,
      };
      const page = await openAdmin("/platform", {
        ...platformAnswers(ready),
        fetchPlatform: {
          channels: [channel],
          history: [],
          events: [],
          importFailures: [],
        },
        fetchChannels: [channel],
      });
      await until(() =>
        (betaPanel(page.container).textContent ?? "").includes("Beta")
      );
      const text = betaPanel(page.container).textContent ?? "";
      return {
        badge: text.includes("Waiting for admin update"),
        row: text.includes("Waits for the admin to be updated."),
        platformFault: text.includes("trying again after a platform fault"),
      };
    };

    expect({
      waiting: await shown(true),
      notWaiting: await shown(false),
    }).toStrictEqual({
      waiting: { badge: true, row: true, platformFault: false },
      notWaiting: { badge: false, row: false, platformFault: false },
    });
  });
});

describe("moving a channel's organizations", () => {
  it("promotes a release only once staff confirm, naming the channel, the release and how many organizations move", async () => {
    const page = await openPlatform();
    await press(() => betaPanel(page.container), "Promote");
    const asked = {
      words: question()?.textContent ?? "",
      focus: document.activeElement?.textContent?.trim(),
    };
    await press(() => question() ?? document, "Promote");
    await until(() => page.sent("promoteReleaseFn").length > 0);

    expect({
      title: asked.words.includes("Promote 39.01.10 to Beta?"),
      reach: asked.words.includes(
        "3 organizations on Beta will update to 39.01.10"
      ),
      focus: asked.focus,
      sent: page.sent("promoteReleaseFn"),
    }).toStrictEqual({
      title: true,
      reach: true,
      focus: "Cancel",
      // Made only from the release the page showed.
      sent: [
        { channel: "beta", releaseId: "39.01.10", fromReleaseId: "39.01.09" },
      ],
    });
  });

  it("promotes only from the release staff were asked about, though someone else moves the channel while they decide", async () => {
    let now = beta;
    const page = await openPlatform(() => now);
    await act(() => {
      FakeLiveSocket.opened.at(-1)?.open();
    });
    await press(() => betaPanel(page.container), "Promote");
    now = { ...beta, releaseId: "39.01.11" };
    await act(() => {
      FakeLiveSocket.opened.at(-1)?.tell("org:acme");
    });
    await settle();
    const moved = betaPanel(page.container).textContent?.includes("39.01.11");
    await press(() => question() ?? document, "Promote");
    await until(() => page.sent("promoteReleaseFn").length > 0);

    expect({ moved, sent: page.sent("promoteReleaseFn") }).toStrictEqual({
      moved: true,
      sent: [
        { channel: "beta", releaseId: "39.01.10", fromReleaseId: "39.01.09" },
      ],
    });
  });

  it("resumes a channel's halted rollout only once staff confirm, naming how many organizations try again", async () => {
    const page = await openPlatform();
    await press(() => betaPanel(page.container), "Resume");
    const words = question()?.textContent ?? "";
    await press(() => question() ?? document, "Resume");
    await until(() => page.sent("resumeRolloutFn").length > 0);

    expect({
      title: words.includes("Resume Beta rollout?"),
      reach: words.includes(
        "Retries failed deploys for 2 organizations on Beta using each organization's target release"
      ),
      sent: page.sent("resumeRolloutFn"),
    }).toStrictEqual({ title: true, reach: true, sent: [{ channel: "beta" }] });
  });

  it("moves nothing when staff cancel or press Escape", async () => {
    const page = await openPlatform();
    /** Asks `name`, cancels, asks again and presses Escape: whether the question stayed open each time. */
    const askAndLeave = async (name: string) => {
      await press(() => betaPanel(page.container), name);
      await press(() => question() ?? document, "Cancel");
      const cancelled = { open: question() !== null };
      await press(() => betaPanel(page.container), name);
      await escape();
      return [cancelled, { open: question() !== null }];
    };
    const outcomes = [
      ...(await askAndLeave("Promote")),
      ...(await askAndLeave("Resume")),
    ];

    expect({
      outcomes,
      promoted: page.sent("promoteReleaseFn"),
      resumed: page.sent("resumeRolloutFn"),
    }).toStrictEqual({
      outcomes: [
        { open: false },
        { open: false },
        { open: false },
        { open: false },
      ],
      promoted: [],
      resumed: [],
    });
  });
});

describe("a company waiting for its maintenance window", () => {
  it("says it waits for its window and when that opens, in its channel's line and its own", async () => {
    const stable: ChannelProgress = {
      ...beta,
      channel: "stable",
      halted: false,
      waitsForAdmin: false,
      total: 2,
      upToDate: 1,
      following: 2,
      clients: [
        {
          id: "c",
          name: "Cork",
          state: "up_to_date",
          windowOpensAt: null,
          place: null,
          late: null,
          held: false,
          step: null,
          since: null,
          reason: null,
          running: "39.01.10",
          pinnedReleaseId: null,
          error: null,
          retrying: null,
        },
        {
          id: "d",
          name: "Dune",
          state: "window",
          windowOpensAt: new Date(Date.UTC(2039, 0, 10, 21, 0)),
          place: null,
          late: null,
          held: false,
          step: null,
          since: null,
          reason: null,
          running: "39.01.09",
          pinnedReleaseId: null,
          error: null,
          retrying: null,
        },
      ],
    };
    const page = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatform: {
        channels: [stable],
        history: [],
        events: [],
        importFailures: [],
      },
      fetchChannels: [stable],
    });
    const panel =
      page.container.querySelector(
        'section[aria-labelledby="channel-stable"]'
      ) ?? page.container;
    const words = panel.textContent ?? "";

    expect({
      summary: words.includes(
        "2 organizations: 1 waiting for maintenance window"
      ),
      line: words.includes(
        "DuneWaiting for its window: opens 10 Jan 2039, 21:00 UTC"
      ),
    }).toStrictEqual({ summary: true, line: true });
  });
});

describe("Platform's figure of who is up to date", () => {
  it("counts pinned companies apart from those up to date with their channel", async () => {
    const stable: ChannelProgress = {
      ...beta,
      channel: "stable",
      halted: false,
      waitsForAdmin: false,
      total: 2,
      upToDate: 1,
      following: 1,
      clients: [
        {
          id: "c",
          name: "Cork",
          state: "up_to_date",
          running: "39.01.09",
          windowOpensAt: null,
          place: null,
          late: null,
          held: false,
          step: null,
          since: null,
          reason: null,
          pinnedReleaseId: null,
          error: null,
          retrying: null,
        },
        {
          id: "d",
          name: "Dock",
          state: "pinned",
          running: "39.01.08",
          windowOpensAt: null,
          place: null,
          late: null,
          held: false,
          step: null,
          since: null,
          reason: null,
          pinnedReleaseId: "39.01.08",
          error: null,
          retrying: null,
        },
      ],
    };
    const { container } = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatform: {
        channels: [stable],
        history: [],
        events: [],
        importFailures: [],
      },
    });

    expect(figureOf(container, "On channel release")).toBe(
      "On channel release1 of 1Running channel release"
    );
  });
});

/** The dialog open now. */
const dialog = () => document.querySelector('[role="dialog"]');

/** Stable: on 39.01.09, 39.01.10 to promote, as Platform reads it. */
const stableOn: ChannelProgress = {
  ...beta,
  channel: "stable",
  halted: false,
  waitsForAdmin: false,
  promotable: [{ releaseId: "39.01.10", back: false }],
};

/** What a move of Stable to 39.01.10 does, as the dialog reads it. */
const stableMove: ChangePreview = {
  change: {
    action: "channel.promote",
    channel: "stable",
    releaseId: "39.01.10",
  },
  channel: "stable",
  organization: null,
  pinnedReleaseId: null,
  fromReleaseId: "39.01.09",
  reach: 40,
  releaseId: "39.01.10",
  changes: {
    direction: "adds",
    since: "39.01.09",
    commits: [
      { commit: "a".repeat(40), subject: "feat(workflows): run on a schedule" },
      {
        commit: "b".repeat(40),
        subject: "fix(connect): Outlook invites keep their time zone",
      },
      { commit: "c".repeat(40), subject: "chore(deps): a newer zod" },
    ],
    complete: true,
  },
  cautions: [
    {
      kind: "fresh_on_beta",
      since: new Date(fixedNow.getTime() - 2 * 3_600_000),
    },
  ],
  estimate: null,
};

describe("a change to Stable", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("says first what a move of Stable does, what is in it compared with what runs now, and why to stop; then moves it from the release it showed", async () => {
    // Not a fake `Date`: the answers hold dates, which Start's serializer refuses while `Date` is faked.
    vi.spyOn(Date, "now").mockReturnValue(fixedNow.getTime());
    const page = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatform: {
        channels: [stableOn],
        history: [],
        events: [],
        importFailures: [],
      },
      fetchChannels: [stableOn],
      previewChangeFn: stableMove,
      promoteReleaseFn: { done: true, refused: null },
    });
    const sent = (fn: string) =>
      page.calls.filter((call) => call.fn === fn).map((call) => call.data);
    const panel = () =>
      page.container.querySelector(
        'section[aria-labelledby="channel-stable"]'
      ) ?? page.container;
    await press(panel, "Promote");
    await until(() => (dialog()?.textContent ?? "").includes("What it does"));
    const words = dialog()?.textContent ?? "";
    await press(() => dialog() ?? document, "Move Stable");
    await until(() => sent("promoteReleaseFn").length > 0);

    expect({
      title: words.includes("Move Stable from 39.01.09 to 39.01.10?"),
      recorded: words.includes(
        "Recorded with your name, and told to Grasp’s alert channels."
      ),
      does: words.includes(
        "40 organizations on Stable get 39.01.10, a few at a time"
      ),
      inIt: words.includes(
        "Compared with 39.01.09, which Stable runs now:NewRun on a scheduleFixesOutlook invites keep their time zoneOtherA newer zod"
      ),
      link: words.includes("See everything in 39.01.10"),
      // What staff must not miss comes first.
      stopFirst:
        words.indexOf("Before you go ahead") < words.indexOf("What it does"),
      stop: words.includes(
        "Before you go ahead39.01.10 reached Beta only 2 hours ago."
      ),
      asked: sent("previewChangeFn"),
      moved: sent("promoteReleaseFn"),
    }).toStrictEqual({
      title: true,
      recorded: true,
      does: true,
      inIt: true,
      link: true,
      stopFirst: true,
      stop: true,
      asked: [
        { action: "channel.promote", channel: "stable", releaseId: "39.01.10" },
      ],
      moved: [
        { channel: "stable", releaseId: "39.01.10", fromReleaseId: "39.01.09" },
      ],
    });
  });
});

/** How long deploys usually take in these tests: 3 to 5 minutes, late past 6. */
const usual = { low: 3 * 60_000, high: 5 * 60_000, lateAfter: 6 * 60_000 };

/** The dialog's words for a move of Stable with `estimate`. */
const wordsWith = async (estimate: ChangePreview["estimate"]) => {
  const page = await openAdmin("/platform", {
    ...platformAnswers(ready),
    fetchPlatform: {
      channels: [stableOn],
      history: [],
      events: [],
      importFailures: [],
    },
    fetchChannels: [stableOn],
    previewChangeFn: { ...stableMove, estimate },
  });
  const panel = () =>
    page.container.querySelector('section[aria-labelledby="channel-stable"]') ??
    page.container;
  await press(panel, "Promote");
  await until(() => (dialog()?.textContent ?? "").includes("What it does"));
  return dialog()?.textContent ?? "";
};

describe("what a move of Stable says", () => {
  it("says how long a deploy usually takes, who waits for a window and whom it leaves out until someone retries them; no time while too few were measured", async () => {
    const measured = await wordsWith({
      windows: 2,
      setAside: 1,
      failed: 0,
      usual,
    });
    const unmeasured = await wordsWith({
      windows: 0,
      setAside: 0,
      failed: 0,
      usual: null,
    });

    expect({
      measured: measured.includes(
        "one first, then more as each one succeeds. Each deploy usually takes about 3 to 5 minutes. 2 wait for their maintenance window and get it once it opens. 1 was set aside after platform faults: it doesn't get it until someone retries it. Organizations pinned to a release stay where they are."
      ),
      unmeasured: unmeasured.includes(
        "as each one succeeds. Organizations pinned"
      ),
    }).toStrictEqual({ measured: true, unmeasured: true });
  });
});

/** One organization of a channel, waiting unless told otherwise. */
const progressRow = (
  id: string,
  overrides: Partial<ChannelProgress["clients"][number]>
): ChannelProgress["clients"][number] => ({
  id,
  name: id,
  state: "waiting",
  windowOpensAt: null,
  place: null,
  late: null,
  held: false,
  step: null,
  since: null,
  reason: null,
  running: "39.01.09",
  pinnedReleaseId: null,
  error: null,
  retrying: null,
  ...overrides,
});

/** Stable rolling out with `clients` and `rollout`'s own fields. */
const rollingOut = (
  clients: ChannelProgress["clients"],
  rollout: Partial<NonNullable<ChannelProgress["rollout"]>>
): ChannelProgress => ({
  ...beta,
  channel: "stable",
  halted: false,
  waitsForAdmin: false,
  total: clients.length,
  upToDate: 0,
  following: clients.length,
  clients,
  readAt: fixedNow,
  rollout: {
    status: "running",
    releaseId: "39.01.10",
    startedAt: new Date(Date.UTC(2026, 10, 30, 10, 12)),
    startedBy: "ann@grasp.test",
    done: 0,
    following: clients.length,
    restoring: 0,
    deploying: 0,
    waiting: 0,
    failed: 0,
    windows: 0,
    nextWindowAt: null,
    setAside: 0,
    usual,
    ...rollout,
  },
});

/** Stable's part of Platform, showing `stable`, its words. */
const stableWords = async (stable: ChannelProgress): Promise<string> => {
  const page = await openAdmin("/platform", {
    ...platformAnswers(ready),
    fetchPlatform: {
      channels: [stable],
      history: [],
      events: [],
      importFailures: [],
    },
    fetchChannels: [stable],
  });
  const panel =
    page.container.querySelector('section[aria-labelledby="channel-stable"]') ??
    page.container;
  return panel.textContent ?? "";
};

describe("a channel's rollout as it goes", () => {
  it("says how many have it, who started it, how long a deploy usually takes and who it leaves out, then each organization in its order: deploying with its step, waiting with its place, waiting for its window with its day, failed or set aside with why", async () => {
    const tomorrow = new Date(Date.UTC(2026, 11, 1, 16, 0));
    const words = await stableWords(
      rollingOut(
        [
          progressRow("Acme", {
            state: "deploying",
            step: "probe",
            since: new Date(Date.UTC(2026, 10, 30, 11, 58)),
          }),
          progressRow("Cork", { place: 1 }),
          progressRow("Fin", { state: "window", windowOpensAt: tomorrow }),
          progressRow("Bolt", {
            state: "failed",
            error: "probe_failed",
            reason: "The new release didn't answer its health check.",
          }),
          progressRow("Eel", {
            state: "set_aside",
            reason: "Cloudflare refused too many requests.",
          }),
        ],
        {
          deploying: 1,
          waiting: 1,
          windows: 1,
          nextWindowAt: tomorrow,
          failed: 1,
          setAside: 1,
        }
      )
    );

    expect({
      badge: words.includes("Rolling out"),
      // How many have it, who started it, how long a deploy usually takes,
      // then who it leaves out for now: no promise of when.
      rollout: words.includes(
        "0 of 5 have it · 1 deploying · 1 waiting · 1 failed · 1 set aside · 1 waiting for its windowStarted 10:12 UTC by ann@grasp.test.Each deploy usually takes about 3 to 5 minutes.1 waits for its window (opens 1 Dec 2026, 16:00 UTC), 1 failed and needs a retry, 1 was set aside after platform faults."
      ),
      deploying: words.includes(
        "AcmeDeploying: checking it works, since 11:58 UTCCork"
      ),
      waiting: words.includes("CorkWaiting · 1st in lineFin"),
      window: words.includes(
        "FinWaiting for its window: opens 1 Dec 2026, 16:00 UTC"
      ),
      failed: words.includes(
        "BoltFailed: The new release didn't answer its health check."
      ),
      setAside: words.includes(
        "EelSet aside after platform faults: Cloudflare refused too many requests."
      ),
      promised: words.includes("All done") || words.includes(" in about "),
    }).toStrictEqual({
      badge: true,
      rollout: true,
      deploying: true,
      waiting: true,
      window: true,
      failed: true,
      setAside: true,
      promised: false,
    });
  });

  it("says a deploy running past its usual length takes longer than usual; one putting the previous release back never is and is named among those left out, and one the pass retries waits in line", async () => {
    const since = new Date(fixedNow.getTime() - 25 * 60_000);
    const words = await stableWords(
      rollingOut(
        [
          progressRow("Acme", {
            state: "deploying",
            step: "install",
            since,
            late: usual,
          }),
          progressRow("Bolt", {
            state: "deploying",
            step: "restore",
            since,
          }),
          progressRow("Cork", { place: 1, retrying: "platform_fault" }),
        ],
        { done: 1, deploying: 2, restoring: 1, waiting: 1 }
      )
    );

    expect({
      late: words.includes(
        "AcmeDeploying: installing it, since 11:35 UTC · taking longer than usual (usually 3 to 5 minutes)Bolt"
      ),
      restore: words.includes(
        "BoltDeploying: putting the previous release back, since 11:35 UTCCork"
      ),
      retrying: words.includes(
        "CorkWaiting · 1st in line · trying again after a platform fault"
      ),
      leftOut: words.includes("1 is putting the previous release back."),
    }).toStrictEqual({
      late: true,
      restore: true,
      retrying: true,
      leftOut: true,
    });
  });
});

describe("a long list of changes in the confirmation", () => {
  it("lists the first five changes and how many more, then the link to the release's page", async () => {
    const page = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatform: {
        channels: [stableOn],
        history: [],
        events: [],
        importFailures: [],
      },
      fetchChannels: [stableOn],
      previewChangeFn: {
        ...stableMove,
        changes: {
          direction: "adds",
          since: "39.01.09",
          commits: Array.from({ length: 12 }, (_, index) => ({
            commit: String(index).padStart(40, "0"),
            subject: `fix(web): change ${String(index + 1)}`,
          })),
          complete: true,
        },
      },
    });
    const panel = () =>
      page.container.querySelector(
        'section[aria-labelledby="channel-stable"]'
      ) ?? page.container;
    await press(panel, "Promote");
    await until(() => (dialog()?.textContent ?? "").includes("What it does"));
    const words = dialog()?.textContent ?? "";

    expect({
      fifth: words.includes("change 5"),
      sixth: words.includes("change 6"),
      more: words.includes("and 7 moreSee everything in 39.01.10"),
    }).toStrictEqual({ fifth: true, sixth: false, more: true });
  });
});

describe("reading what a change to Stable does", () => {
  it("says a failed read with Try again, and reads afresh on each opening, never offering the change on an earlier reading", async () => {
    let reads = 0;
    // The first read fails; the next ones answer, each a release later.
    const page = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatform: {
        channels: [stableOn],
        history: [],
        events: [],
        importFailures: [],
      },
      fetchChannels: [stableOn],
      previewChangeFn: () => {
        reads += 1;
        if (reads === 1) {
          throw new FailedError();
        }
        return { ...stableMove, fromReleaseId: `39.01.0${String(reads)}` };
      },
      promoteReleaseFn: { done: true, refused: null },
    });
    const panel = () =>
      page.container.querySelector(
        'section[aria-labelledby="channel-stable"]'
      ) ?? page.container;
    await press(panel, "Promote");
    await until(() =>
      (dialog()?.textContent ?? "").includes("couldn’t be read")
    );
    const failedWords = dialog()?.textContent ?? "";
    const offeredWhileFailed = buttonIn(
      dialog() ?? document,
      "Go ahead"
    )?.disabled;
    await press(() => dialog() ?? document, "Try again");
    await until(() => (dialog()?.textContent ?? "").includes("What it does"));
    const second = dialog()?.textContent ?? "";
    await press(() => dialog() ?? document, "Cancel");
    // Opened again: a new reading, not the last one's.
    await press(panel, "Promote");
    const reopened = dialog()?.textContent ?? "";
    await until(() =>
      (dialog()?.textContent ?? "").includes("from 39.01.03 to")
    );

    expect({
      failed: failedWords.includes(
        "Reading it failed just now. Nothing has changed."
      ),
      offeredWhileFailed,
      second: second.includes("Move Stable from 39.01.02 to 39.01.10?"),
      reopenedStale: reopened.includes("39.01.02"),
      reads,
    }).toStrictEqual({
      failed: true,
      offeredWhileFailed: true,
      second: true,
      reopenedStale: false,
      reads: 3,
    });
  });
});

describe("Platform's channels and Maintenance, as staff find their way", () => {
  it("says a channel with no release waits for one to be promoted, opens each of a channel's organizations on its Setup, and has its releases on a page of their own", async () => {
    const stable: ChannelProgress = {
      ...beta,
      channel: "stable",
      releaseId: null,
      halted: false,
      total: 0,
      upToDate: 0,
      following: 0,
      clients: [],
      promotable: [],
    };
    const page = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatform: {
        channels: [beta, stable],
        history: [],
        events: [],
        importFailures: [],
      },
      fetchChannels: [beta, stable],
    });
    // Each channel's own section, or none: never the whole page, whose list
    // of what needs a look links to the same Setups.
    const panelOf = (channel: string) =>
      page.container.querySelector(
        `section[aria-labelledby="channel-${channel}"]`
      );
    const stablePanel = panelOf("stable");
    const betaSection = panelOf("beta");

    expect({
      stableWaits:
        stablePanel?.textContent?.includes(
          "No release assigned. Promote a release to Stable before organizations on this channel receive updates."
        ) ?? false,
      opensSetup:
        betaSection === null
          ? false
          : links(betaSection).includes("/organizations/a/setup"),
      releases: links(page.container).includes("/platform/releases"),
    }).toStrictEqual({ stableWaits: true, opensSetup: true, releases: true });
  });

  it("lists on Maintenance what staff did, an organization named as the grid has it", async () => {
    const { container } = await openAdmin("/platform/maintenance", {
      fetchClientGrid: [gridRow({ id: "laggard", name: "Laggard" })],
      fetchPlatform: {
        channels: [],
        history: [],
        events: [
          {
            id: "create-laggard",
            at: new Date(Date.UTC(2026, 10, 30, 12, 0)),
            actor: "staff@grasp.test",
            action: "client.create",
            clientId: "laggard",
            target: null,
          },
        ],
        importFailures: [],
      },
      fetchAlertChannelsFn: [],
    });

    expect({
      rows: rowsOf(container, "done-here"),
      opens: links(
        container.querySelector('section[aria-labelledby="done-here"]') ??
          container
      ),
    }).toStrictEqual({
      rows: [
        "staff@grasp.test added Laggard30 Nov 2026, 12:00 UTCOrganization",
      ],
      opens: ["/organizations/laggard/setup"],
    });
  });
});

/** What `element` is called: its label, or its words. */
const nameOf = (element: Element): string =>
  (element.getAttribute("aria-label") ?? element.textContent ?? "").trim();

/** Presses what is named `name` (its label, or its words) among `main`'s buttons and the open menu's or list's items. */
const pressNamed = async (name: string) => {
  await until(() =>
    [
      ...document.querySelectorAll(
        'main button,[role="menuitemradio"],[role="option"]'
      ),
    ].some((element) => nameOf(element).startsWith(name))
  );
  await act(() => {
    [
      ...document.querySelectorAll<HTMLElement>(
        'main button,[role="menuitemradio"],[role="option"]'
      ),
    ]
      .find((element) => nameOf(element).startsWith(name))
      ?.click();
  });
  await settle();
};

/** Types `value` into the search named `name`, as a person does. */
const search = async (name: string, value: string) => {
  const field = document.querySelector<HTMLInputElement>(
    `main input[aria-label="${name}"]`
  );
  await act(() => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, value);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};

/** The names (row titles) of the list headed `id`. */
const namesOf = (root: Element, id: string): string[] =>
  [
    ...root.querySelectorAll(
      `ul[aria-labelledby="${id}"] > li [data-slot="item-title"]`
    ),
  ].map((title) => {
    const detail =
      title.querySelector('[data-slot="item-detail"]')?.textContent ?? "";
    const words = title.textContent ?? "";
    return (
      words.endsWith(detail)
        ? words.slice(0, words.length - detail.length)
        : words
    ).trim();
  });

describe("finding one thing in Platform's long lists", () => {
  it("narrows what needs a look by what each needs and by name, says how many it shows, and Clear filters shows them all again", async () => {
    const failed = ["Acme", "Bolt", "Cork", "Dock", "Eel"].map((name) =>
      gridRow({
        id: name.toLowerCase(),
        name,
        lastDeploy: { releaseId: "39.01.10", status: "failed", at: new Date() },
      })
    );
    const silent = ["Fin", "Gull", "Hake"].map((name) =>
      gridRow({ id: name.toLowerCase(), name })
    );
    const page = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchClientGrid: [...failed, ...silent],
      fetchGridLive: Object.fromEntries([
        ...failed.map(({ id }) => [
          id,
          id === "bolt" ? liveOf("unreachable") : liveOf(),
        ]),
        ...silent.map(({ id }) => [id, liveOf("unreachable")]),
      ]),
    });
    const listed = () => namesOf(page.container, "needs-a-look");
    await until(() => listed().length === 8);
    const all = listed();

    await pressNamed("Show: All issues");
    await pressNamed("Unreachable (4)");
    const notAnswering = {
      names: listed(),
      count: page.main().includes("4 of 8 organizations"),
    };
    await search("Search organizations needing attention", "gu");
    const byName = listed();
    const destination = () =>
      page.container
        .querySelector('ul[aria-labelledby="needs-a-look"] a')
        ?.getAttribute("href");
    const monitoring = destination();
    await search("Search organizations needing attention", "bolt");
    const unreachableWithFailure = destination();
    const firstIssue = page.container.querySelector(
      'ul[aria-labelledby="needs-a-look"] [data-slot="item-description"]'
    )?.textContent;
    await pressNamed("Show: Unreachable (4)");
    await pressNamed("Deploy failed (5)");
    const failedDeploy = destination();
    await search("Search organizations needing attention", "nobody");
    const none = page
      .main()
      .includes("No matching organizations need attention.");
    await pressNamed("Clear filters");

    expect({
      all,
      notAnswering,
      byName,
      none,
      cleared: listed(),
      monitoring,
      unreachableWithFailure,
      firstIssue,
      failedDeploy,
      setup: destination(),
    }).toStrictEqual({
      monitoring: "/organizations/gull/monitoring",
      unreachableWithFailure: "/organizations/bolt/monitoring",
      firstIssue: "Core unreachable. Last deploy failed (39.01.10).",
      failedDeploy: "/organizations/bolt/setup",
      setup: "/organizations/acme/setup",
      all: [
        "Fin",
        "Gull",
        "Hake",
        "Acme",
        "Bolt",
        "Cork",
        "Dock",
        "Eel",
      ].toSorted((a, b) => a.localeCompare(b)),
      notAnswering: { names: ["Bolt", "Fin", "Gull", "Hake"], count: true },
      byName: ["Gull"],
      none: true,
      cleared: all,
    });
  });

  it("finds a release by its title or number and filters by how far each went, every row opening its page", async () => {
    const releases = Array.from({ length: 8 }, (_, at) => ({
      id: `39.01.${String(20 - at)}`,
      commitSha: String(at).repeat(40),
      notes:
        at === 3
          ? "feat(workflows): run on a schedule"
          : `fix(web): change ${String(at)}`,
      builtAt: new Date(Date.UTC(2026, 10, 30, 12, at)),
      importedAt: new Date(Date.UTC(2026, 10, 30, 12, at + 1)),
    }));
    const page = await openAdmin("/platform/releases", {
      fetchReleases: {
        releases,
        older: null,
        channelsOn: {
          "39.01.20": ["edge"],
          "39.01.19": ["edge", "beta"],
          "39.01.17": ["edge", "beta", "stable"],
        },
        failures: [],
      },
    });
    const listed = () => namesOf(page.container, "every-release");
    const every = listed().length;
    const opens = links(page.container).includes("/platform/releases/39.01.19");

    await search("Search releases", "schedule");
    const titled = listed();
    await pressNamed("Clear filters");
    await pressNamed("Show: All releases");
    await pressNamed("Reached Beta (2)");
    const reachedBeta = listed();
    await pressNamed("Show: Reached Beta");
    await pressNamed("Never on a channel (5)");
    const neverOn = listed().length;

    expect({
      every,
      titled,
      beta: reachedBeta,
      never: neverOn,
      opens,
    }).toStrictEqual({
      every: 8,
      titled: ["39.01.17"],
      beta: ["39.01.19", "39.01.17"],
      never: 5,
      opens: true,
    });
  });
});

describe("Platform's Offboarded at a glance", () => {
  it("counts who can be taken back, who is ready to delete and who is being deleted, says each one's stage, and how much of its retention is left", async () => {
    const { container } = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [
        offboarded(),
        offboarded({ clientId: "due", name: "Due", deletable: true }),
        offboarded({ clientId: "going", name: "Going", deleted: 2 }),
      ],
    });
    const says = (name: string, stage: string) =>
      offboardedItem(container, name).text.includes(stage);

    expect({
      back: figureOf(container, "Restorable"),
      due: figureOf(container, "Ready to delete"),
      going: figureOf(container, "Deleting"),
      stages: [
        says("gone", "Data retained"),
        says("due", "Ready to delete"),
        says("going", "Deleting"),
      ],
      retention: [...container.querySelectorAll('[role="meter"]')].map(
        (meter) => meter.getAttribute("aria-valuetext")
      ),
    }).toStrictEqual({
      back: `Restorable1Within the ${retentionDays}-day retention period`,
      due: "Ready to delete1Retention period ended",
      going: "Deleting1Resources remaining",
      stages: [true, true, true],
      retention: [
        `${retentionDays - 1} of ${retentionDays} retention days remaining`,
      ],
    });
  });
});

describe("a channel's release and its moves", () => {
  it("says since when a channel runs its release and who set it, and promotes the release staff found in its list", async () => {
    const channel: ChannelProgress = {
      ...beta,
      halted: false,
      promotable: [
        { releaseId: "39.01.10", back: false },
        { releaseId: "39.01.08", back: true },
      ],
    };
    const page = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatform: {
        channels: [channel],
        history: [
          {
            channel: "beta",
            releaseId: "39.01.09",
            from: "39.01.08",
            back: false,
            actor: "ann@grasp.test",
            at: new Date(Date.UTC(2026, 10, 29, 7, 34)),
          },
        ],
        events: [],
        importFailures: [],
      },
      fetchChannels: [channel],
      promoteReleaseFn: { done: true, refused: null },
    });
    const sent = () =>
      page.calls
        .filter((call) => call.fn === "promoteReleaseFn")
        .map((call) => call.data);
    const since = (betaPanel(page.container).textContent ?? "").includes(
      "Active since 29 Nov 2026, 07:34 UTC · set by ann@grasp.test"
    );

    await pressNamed("Show available releases");
    await pressNamed("39.01.08 (rollback)");
    await press(() => betaPanel(page.container), "Promote");
    const asked = question()?.textContent ?? "";
    await press(() => question() ?? document, "Promote");
    await until(() => sent().length > 0);

    expect({
      since,
      asked: asked.includes("Promote 39.01.08 to Beta?"),
      sent: sent(),
    }).toStrictEqual({
      since: true,
      asked: true,
      sent: [
        { channel: "beta", releaseId: "39.01.08", fromReleaseId: "39.01.09" },
      ],
    });
  });
});

describe("Platform's Readiness while a line isn't ready", () => {
  it("says how many required lines are ready, lists what is open first, and folds the ready ones under a line that counts them", async () => {
    const readiness: Readiness = {
      checks: [
        {
          id: "destination",
          title: "A hosting destination",
          required: true,
          status: "ready",
          words: "Grasp Cloud EU is ready.",
        },
        ...blocked.checks,
        {
          id: "mail",
          title: "Mail",
          required: false,
          status: "not_configured",
          words: "Mail isn't set up.",
        },
      ],
      blocking: 1,
      importFailures: 0,
    };
    const { container } = await openAdmin(
      "/platform",
      platformAnswers(readiness)
    );
    const part =
      container.querySelector('section[aria-labelledby="readiness"]') ??
      container;

    expect({
      meter: part
        .querySelector('[role="meter"]')
        ?.getAttribute("aria-valuetext"),
      open: namesOf(container, "readiness"),
      folded: buttonIn(part, "1 check ready")?.getAttribute("aria-expanded"),
    }).toStrictEqual({
      meter: "1 of 2 required checks ready",
      open: ["A release", "Mail"],
      folded: "false",
    });
  });
});

describe("one release's page", () => {
  it("says at a glance how many run it, the furthest channel it reached and how many changes it holds, and opens each organization that runs it", async () => {
    const { container } = await openAdmin("/platform/releases/39.01.10", {
      fetchRelease: {
        id: "39.01.10",
        commitSha: "a".repeat(40),
        notes: "feat(workflows): run on a schedule",
        builtAt: new Date(Date.UTC(2026, 10, 30, 12, 0)),
        importedAt: new Date(Date.UTC(2026, 10, 30, 12, 2)),
        manifestSha256: "b".repeat(64),
        manifest: {
          compatibilityDate: "2026-11-01",
          workers: [],
          changes: stableMove.changes,
        },
        history: [
          {
            channel: "beta",
            releaseId: "39.01.10",
            from: "39.01.09",
            back: false,
            actor: "ann@grasp.test",
            at: new Date(Date.UTC(2026, 10, 30, 14, 0)),
          },
          {
            channel: "edge",
            releaseId: "39.01.10",
            from: "39.01.09",
            back: false,
            actor: "system",
            at: new Date(Date.UTC(2026, 10, 30, 12, 2)),
          },
        ],
        running: [
          { id: "acme", name: "Acme" },
          { id: "bolt", name: "Bolt" },
        ],
      },
    });

    expect({
      running: figureOf(container, "Active deployments"),
      furthest: figureOf(container, "Furthest channel"),
      changes: figureOf(container, "Changes"),
      built: figureOf(container, "Built"),
      opens: links(
        container.querySelector('section[aria-labelledby="runs"]') ?? container
      ),
    }).toStrictEqual({
      running: "Active deployments2organizations",
      furthest: "Furthest channelBeta2 channels reached",
      changes: "Changes3Since 39.01.09",
      built: "Built30 Nov 202612:00 UTC",
      opens: ["/organizations/acme/setup", "/organizations/bolt/setup"],
    });
  });

  it("shows a release of a format the deployer no longer reads, saying it can't be deployed, without what its manifest says", async () => {
    const { container } = await openAdmin("/platform/releases/26.11.3", {
      fetchRelease: {
        id: "26.11.3",
        commitSha: "a".repeat(40),
        notes: "feat(core): an older format",
        builtAt: new Date(Date.UTC(2026, 10, 2, 12, 0)),
        importedAt: new Date(Date.UTC(2026, 10, 2, 12, 2)),
        manifestSha256: "b".repeat(64),
        manifest: null,
        history: [],
        running: [],
      },
    });
    const record =
      container.querySelector('section[aria-labelledby="record"]')
        ?.textContent ?? "";

    expect({
      changes: figureOf(container, "Changes"),
      holds:
        container.querySelector('section[aria-labelledby="holds"]')
          ?.textContent ?? "",
      compatibility: record.includes("Compatibility date"),
      sha: record.includes("b".repeat(64)),
    }).toStrictEqual({
      changes:
        "ChangesUnavailableBuilt in a format this deployer no longer reads: it can't be deployed or rolled back to",
      holds:
        "What changedfeat(core): an older formatBuilt in a format this deployer no longer reads: it can't be deployed or rolled back to.",
      compatibility: false,
      sha: true,
    });
  });
});
