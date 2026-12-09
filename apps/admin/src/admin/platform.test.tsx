// @vitest-environment happy-dom
import { retentionDays } from "@grasp-os/shared/deployer/hosting";
import type { OffboardedClient } from "@grasp-os/shared/deployer/hosting";
import type { Readiness } from "@grasp-os/shared/deployer/platform";
import type {
  ChangePreview,
  ChannelProgress,
} from "@grasp-os/shared/deployer/rollout";
import { describe, expect, it } from "vite-plus/test";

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
    (each) => each.textContent === "Delete its resources"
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
      .find((button) => button.textContent === "Take it back")
      ?.click();
  });
  await settle();
};

describe("Home's banner and Platform's Readiness", () => {
  it("says on Home that Grasp can't onboard an organization yet while a required check blocks, and on Platform what stops it", async () => {
    const home = await openAdmin("/", { fetchReadiness: blocked });
    const banner = home
      .main()
      .includes("Grasp can't onboard an organization yet");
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
    const banner = home.main().includes("1 release didn't import.");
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
        "26.11.952 didn't importIts manifest is larger than the 1.9 MB a manifest may be. Tried again from about 29 Nov 2026, 07:34 UTC.Import failed",
        "26.11.951 didn't importIts manifest names another release. It won't be tried again.Import failed",
      ],
    });
  });

  it("says at a glance on Platform that onboarding is ready, with no Readiness lines once every one is", async () => {
    const { container } = await openAdmin("/platform", platformAnswers(ready));

    expect({
      figure: figureOf(container, "Onboarding"),
      lines: headings(container).includes("Readiness"),
    }).toStrictEqual({
      figure: "OnboardingReadyNothing stops a new organization",
      lines: false,
    });
  });

  it("shows no banner once nothing required blocks", async () => {
    const { main } = await openAdmin("/", { fetchReadiness: ready });

    expect(main()).not.toContain("Grasp can't onboard");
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
    await until(() => figureOf(container, "Cores answering").includes(" of "));
    const listed = rowsOf(container, "needs-a-look");

    expect({
      cores: figureOf(container, "Cores answering"),
      look: figureOf(container, "Need a look"),
      listed: listed.map((row) => row.slice(0, 4)),
      bolt: listed[0]?.includes("Its core doesn't answer.") ?? false,
      corkPinned: listed[1]?.includes("Stable · Pinned") ?? false,
      failed: main().includes("Its last deploy failed (39.01.10)."),
    }).toStrictEqual({
      cores: "Cores answering3 of 41 not answering",
      look: "Need a look31 deploy failed, 1 not answering, and 1 not read",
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
    await until(() => figureOf(reading.container, "Need a look") !== "");
    const whileReading = {
      look: figureOf(reading.container, "Need a look"),
      allWell: reading.main().includes("Nothing needs a look"),
    };
    const failed = await openAdmin("/platform", answers);

    expect({
      whileReading,
      look: figureOf(failed.container, "Need a look"),
      allWell: failed.main().includes("Nothing needs a look"),
    }).toStrictEqual({
      whileReading: { look: "Need a look", allWell: false },
      look: "Need a look0The accounts couldn’t be read",
      allWell: false,
    });
  });

  it("lists every recent change of a channel's release the admin keeps, set-backs too", async () => {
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
    const listed = rowsOf(container, "changes");

    expect({
      count: listed.length,
      back: listed[1]?.startsWith("Stable set back to 39.01.9") ?? false,
    }).toStrictEqual({ count: 8, back: true });
  });

  it("sums what Grasp's own AI costs, with this month's pace and the organizations near their limit", async () => {
    const now = new Date();
    const period = (back: number) =>
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1))
        .toISOString()
        .slice(0, 7);
    const month = (back: number, micros: number) => ({
      period: period(back),
      micros,
      byFeature: [{ feature: null, micros }],
      byModel: [{ model: "anthropic/claude-sonnet-5-5", micros }],
    });
    const spend: PlatformSpend = {
      thisMonth: month(0, 300_000_000),
      lastMonth: month(1, 200_000_000),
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
      unreported: [],
    };
    const { container, main } = await openAdmin("/platform", {
      ...platformAnswers(ready),
      fetchPlatformSpend: spend,
    });
    await until(() => figureOf(container, "Near their limit") !== "");
    // Before its third day a month's pace says too little, so it isn't said.
    const paced = now.getUTCDate() > 3;

    const acme = container.querySelector(
      '[aria-labelledby="spend-by-organization"] a[href="/organizations/acme/ai-use"]'
    );

    expect({
      acme: acme?.closest("li")?.textContent?.includes("Near its limit"),
      thisMonth: main().includes("$300.00"),
      pace: main().includes("on pace for $"),
      lastMonth: main().includes("$200.00"),
      near: figureOf(container, "Near their limit"),
      leftOut: main().includes(
        "Read from 2 of 3 active organizations. Not in these sums, as their core didn’t answer: Cork."
      ),
    }).toStrictEqual({
      acme: true,
      thisMonth: true,
      pace: paced,
      lastMonth: true,
      near: "Near their limit1of 2 on a limit",
      leftOut: true,
    });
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
      upToDate: figureOf(container, "Up to date"),
      channels: part("channels").includes("This didn’t load"),
      changes: part("changes").includes("This didn’t load"),
      imports: part("needs-a-look").includes(
        "Couldn’t check which releases failed to import."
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
        "No release has gone to a channel yet."
      ),
    }).toStrictEqual({
      unread: {
        upToDate: "Up to dateNot readCouldn’t be read just now",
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
        unreported: [],
      } satisfies PlatformSpend,
    });
    await until(() => figureOf(container, "Near their limit") !== "");

    expect({
      near: figureOf(container, "Near their limit"),
      nothing: main().includes("Nothing on Grasp’s keys this month or last."),
    }).toStrictEqual({
      near: "Near their limit1of 1 on a limit",
      nothing: true,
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
      from: waiting.text.includes("It can be deleted from"),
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
      waits: item.text.includes("It can be deleted from"),
      emptying: item.text.includes("grasp-gone-files still held objects"),
    }).toStrictEqual({ confirm: false, waits: false, emptying: true });
  });

  it("offers taking an organization back while its retention runs, asks the deployer for it, and opens its Setup; not once its retention is over, nor once deleting it began, nor for one never live", async () => {
    const page = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [offboarded()],
      takeBackPlacedClientFn: { runId: "gone-p1", refused: null },
    });
    const offer = page
      .main()
      .includes("Taking it back deploys its current release");
    await takeBackOn(page);
    const opened = page.router.state.location.pathname;
    const asked = page.calls
      .filter(({ fn }) => fn === "takeBackPlacedClientFn")
      .map(({ data }) => data);
    const due = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [offboarded({ deletable: true })],
    });
    const dueOffer = due.main().includes("Take it back");
    const begun = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [offboarded({ deleted: 2 })],
    });
    const begunShows = {
      offer: begun.main().includes("Take it back"),
      says: offboardedItem(begun.container, "gone").text.includes(
        "Deleting its Grasp and its data has begun."
      ),
    };
    const neverLive = await openAdmin("/platform/offboarded", {
      fetchOffboardedClients: [offboarded({ wasLive: false })],
    });
    const neverLiveOffer = neverLive.main().includes("Take it back");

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

    expect(main()).toContain("No organization is offboarded");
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

/** Platform with Beta, every move applied; what it sent, by function. */
const openPlatform = async () => {
  const page = await openAdmin("/platform", {
    ...platformAnswers(ready),
    fetchPlatform: {
      channels: [beta],
      history: [],
      events: [],
      importFailures: [],
    },
    fetchChannels: [beta],
    promoteReleaseFn: { done: true, refused: null },
    resumeRolloutFn: { done: true, refused: null },
  });
  const sent = (fn: string) =>
    page.calls.filter((call) => call.fn === fn).map((call) => call.data);
  return { ...page, sent };
};

/** The button named `name` (its words) in `root`. */
const buttonIn = (root: Element | Document, name: string) =>
  [...root.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === name
  );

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
        badge: text.includes("Waits for admin update"),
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
      reach: asked.words.includes("3 organizations on Beta move to 39.01.10"),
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

  it("resumes a channel's halted rollout only once staff confirm, naming how many organizations try again", async () => {
    const page = await openPlatform();
    await press(() => betaPanel(page.container), "Resume");
    const words = question()?.textContent ?? "";
    await press(() => question() ?? document, "Resume");
    await until(() => page.sent("resumeRolloutFn").length > 0);

    expect({
      title: words.includes("Resume Beta’s rollout?"),
      reach: words.includes(
        "2 organizations on Beta whose deploy failed try again, each with the release it was being given"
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
      summary: words.includes("2 organizations: 1 waiting for its window"),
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

    expect(figureOf(container, "Up to date")).toBe(
      "Up to date1 of 1On their channel’s release"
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
    { kind: "fresh_on_beta", since: new Date(Date.now() - 2 * 3_600_000) },
  ],
  estimate: null,
};

describe("a change to Stable", () => {
  it("says first what a move of Stable does, what is in it compared with what runs now, and why to stop; then moves it from the release it showed", async () => {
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

/** The clock the status screens' tests read their times at: 30 November 2026, 12:00 UTC (`readAt`). */
const fixedNow = new Date(Date.UTC(2026, 10, 30, 12, 0));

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

/** Where the links in `root` go. */
const links = (root: Element): (string | null)[] =>
  [...root.querySelectorAll("a")].map((link) => link.getAttribute("href"));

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
          "No release yet. Promote a release to Stable first: its organizations wait until then."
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

    expect(rowsOf(container, "done-here")).toStrictEqual([
      "staff@grasp.test added Laggard30 Nov 2026, 12:00 UTC",
    ]);
  });
});
