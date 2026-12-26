import type { AdminSummary } from "@grasp-os/shared/admin-summary";
import type { GridRow } from "@grasp-os/shared/deployer/organizations";
// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import {
  daysAgo,
  readySnapshot,
  toldSnapshot,
} from "../../../deployer/test/snapshots.ts";
import {
  act,
  answeredAdmin,
  answeredSummary,
  asksOf,
  gridRow,
  notLinked,
  openAdmin,
  settle,
  summaryOf,
  until,
} from "../../test/app.tsx";
import type { Answers } from "../../test/app.tsx";
import type { ClientAdmin } from "../clients/admin.ts";
import type { ClientSummary } from "../clients/summary.ts";
import type { PlatformSpend } from "./platform-spend-sums.ts";

// The admin's frame and its Home: the sidebar, the table of apps asked
// for, and Home's figures, what needs Grasp and every organization, from
// the grid and each organization's summary (test/admin-pages.test.ts:
// what the Worker reads of them).

const row = (id: string, overrides: Partial<GridRow> = {}): GridRow =>
  gridRow({
    id,
    name: `Acme ${id}`,
    hostname: `${id}.grasp.test`,
    ...overrides,
  });

/** A client whose core doesn't answer now (`error`), never having answered. */
const unread = (
  client: GridRow,
  error: "timeout" | "not_deployed"
): ClientAdmin => ({
  client,
  state: "unreachable",
  error,
});

/**
 * The frame's answers: these clients, what their cores answered, and their
 * summaries, nothing needing Grasp in them.
 */
const frameOf = (
  rows: readonly GridRow[],
  admins: readonly ClientAdmin[],
  more: Answers = {}
): Answers => ({
  fetchClientGrid: rows,
  fetchClientAdmins: admins,
  fetchClientSummaries: admins.map((admin) => summaryOf(admin)),
  fetchReadiness: { checks: [], blocking: 0, importFailures: 0 },
  fetchPlatformSpend: null,
  ...more,
});

/** An app a company asked Grasp for `ago` days ago. */
const asked = (name: string, ago: number) => ({
  id: crypto.randomUUID(),
  name,
  askedAt: daysAgo(ago),
});

/** The text of the overview's row for client `clientId`, in its table of organizations. */
const rowText = (root: Element, clientId: string): string =>
  root
    .querySelector(`main table a[href="/organizations/${clientId}"]`)
    ?.closest("tr")?.textContent ?? "";

/** Why an entry's organization isn't read, as its mark says it: its name, which its tooltip shows. */
const markOf = (entry: Element | undefined): string =>
  entry
    ?.querySelector('[data-slot="sidebar-menu-action"]')
    ?.getAttribute("aria-label") ?? "";

/** The sidebar's entry for `name`, under its organizations. */
const sidebarEntry = (root: Element, name: string): Element | undefined =>
  [...root.querySelectorAll('[data-slot="sidebar"] li')].find((item) =>
    item.textContent?.includes(name)
  );

describe("the admin's frame", () => {
  it("gives staff the admin's own sidebar with every organization, one not read now marked as such, and no other bar", async () => {
    const acme = row("acme");
    const down = row("down");
    const waiting = row("waiting", { status: "provisioning", hostname: null });
    const { container } = await openAdmin(
      "/platform/releases",
      frameOf(
        [acme, down, waiting],
        [
          answeredAdmin({ client: acme }),
          unread(down, "timeout"),
          unread(waiting, "not_deployed"),
        ],
        {
          fetchReleases: {
            releases: [],
            older: null,
            channelsOn: {},
            failures: [],
          },
        }
      )
    );
    const sidebar =
      container.querySelector('[data-slot="sidebar"]')?.textContent ?? "";
    const places = [
      "Home",
      "Platform",
      "Apps asked for",
      "Organizations",
      "Labs",
      "Interviews",
      "Ask Grasp",
    ].map((text) => sidebar.indexOf(text));
    const [acmeEntry, downEntry, waitingEntry] = [acme, down, waiting].map(
      ({ name }) => sidebarEntry(container, name)
    );

    expect({
      placesInOrder:
        places.every((position) => position >= 0) &&
        places.toSorted((a, b) => a - b).every((at, i) => at === places[i]),
      listed: [acmeEntry, downEntry, waitingEntry].map(
        (entry) => entry !== undefined
      ),
      acmeUnread: markOf(acmeEntry).includes("unreachable"),
      downUnreachable: markOf(downEntry).includes("unreachable"),
      waitingNotDeployed: markOf(waitingEntry).includes("not deployed"),
      // The mark explains itself to a pointer, open or folded: its tooltip.
      downExplained:
        downEntry
          ?.querySelector('[data-slot="sidebar-menu-action"]')
          ?.hasAttribute("aria-describedby") ?? false,
      landmarks: [...container.querySelectorAll("aside, nav")].map((each) =>
        each.getAttribute("aria-label")
      ),
      opensAcme:
        container.querySelector('a[href="/organizations/acme"]') !== null,
      oldBar:
        container.querySelector('[aria-label="Console"]') !== null ||
        (container.textContent ?? "").includes("Back to the console"),
    }).toStrictEqual({
      placesInOrder: true,
      listed: [true, true, true],
      acmeUnread: false,
      downUnreachable: true,
      waitingNotDeployed: true,
      downExplained: true,
      // The sidebar, its main list and its organizations each a landmark
      // of their own, then the page's bar and Platform's places.
      landmarks: ["Sidebar", "Main", "Organizations", "Breadcrumb", "Platform"],
      opensAcme: true,
      oldBar: false,
    });
  });

  it("counts and lists what needs Grasp from the summaries alone: a row a kind, naming nothing, with how many, and no core's snapshot read", async () => {
    const acme = row("acme");
    const { container, calls } = await openAdmin("/platform/releases", {
      fetchClientGrid: [acme],
      fetchClientSummaries: [
        summaryOf(answeredAdmin({ client: acme }), [
          { kind: "lead", count: 2 },
          { kind: "read", count: 1 },
        ]),
      ],
      fetchReleases: {
        releases: [],
        older: null,
        channelsOn: {},
        failures: [],
      },
    });
    const inbox = [
      ...container.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((tab) => tab.textContent?.includes("Inbox"));
    const tab = inbox?.textContent;
    // Its row on Home, before the Inbox is open.
    const count =
      sidebarEntry(container, acme.name)?.textContent?.includes(
        "3 things need Grasp"
      ) ?? false;
    await act(() => {
      inbox?.click();
    });
    await settle();
    // The Inbox's rows: each leads into Acme's sections.
    const rows = [
      ...container.querySelectorAll(
        '[data-slot="sidebar"] a[href^="/organizations/acme/"]'
      ),
    ].map((link) => [link.textContent?.trim(), link.getAttribute("href")]);

    expect({
      count,
      tab: tab?.includes("3") ?? false,
      rows,
      snapshots: calls.filter(({ fn }) => fn.startsWith("fetchClientAdmin"))
        .length,
    }).toStrictEqual({
      count: true,
      tab: true,
      rows: [
        [
          expect.stringContaining("Lead interviews due"),
          "/organizations/acme/interviews",
        ],
        [
          expect.stringContaining("Review interviews"),
          "/organizations/acme/interviews",
        ],
      ],
      snapshots: 0,
    });
  });

  it("counts a newer core's needs of kinds this admin doesn't name, and asks for the admin's update for them", async () => {
    const acme = row("acme");
    const summary = summaryOf(answeredAdmin({ client: acme }), [
      { kind: "lead", count: 2 },
    ]);
    const { container } = await openAdmin("/platform/releases", {
      fetchClientGrid: [acme],
      fetchClientSummaries: [
        summary.state === "answered"
          ? { ...summary, summary: { ...summary.summary, unnamedNeeds: 3 } }
          : summary,
      ],
      fetchReleases: {
        releases: [],
        older: null,
        channelsOn: {},
        failures: [],
      },
    });
    const count =
      sidebarEntry(container, acme.name)?.textContent?.includes(
        "5 things need Grasp"
      ) ?? false;
    const inbox = [
      ...container.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((tab) => tab.textContent?.includes("Inbox"));
    await act(() => {
      inbox?.click();
    });
    await settle();
    const rows = [
      ...container.querySelectorAll(
        '[data-slot="sidebar"] a[href^="/organizations/acme"]'
      ),
    ]
      .map((link) => link.textContent?.trim())
      // Its own row, on Home's list, apart: its Inbox lines alone.
      .filter((text) => !text?.startsWith(acme.name));

    expect({ count, rows }).toStrictEqual({
      count: true,
      rows: [
        expect.stringContaining("Lead interviews due"),
        expect.stringContaining("Admin update needed"),
      ],
    });
  });

  it("asks for the update of a core without the summary, after its failed deploy, and for nothing else of it", async () => {
    const ready = row("ready", {
      status: "active",
      rollout: {
        failed: { releaseId: "26.12.4", error: "probe_unanswered" },
        retried: null,
        behind: 0,
        channelStopped: null,
      },
    });
    const { container } = await openAdmin("/platform/releases", {
      fetchClientGrid: [ready],
      fetchClientSummaries: [
        { client: ready, state: "older", billing: notLinked },
      ],
      fetchReleases: {
        releases: [],
        older: null,
        channelsOn: {},
        failures: [],
      },
    });
    const counted =
      sidebarEntry(container, ready.name)?.textContent?.includes(
        "2 things need Grasp"
      ) ?? false;
    const inbox = [
      ...container.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((tab) => tab.textContent?.includes("Inbox"));
    await act(() => {
      inbox?.click();
    });
    await settle();
    const lines = [
      ...container.querySelectorAll(
        '[data-slot="sidebar"] a[href^="/organizations/ready/"]'
      ),
    ].map((link) => [link.textContent ?? "", link.getAttribute("href")]);

    expect({ counted, lines }).toStrictEqual({
      counted: true,
      lines: [
        [
          expect.stringContaining("Deploy failed"),
          "/organizations/ready/setup",
        ],
        [
          expect.stringContaining("Update required"),
          "/organizations/ready/setup",
        ],
      ],
    });
  });

  it("leaves out of the Apps asked for count a company that doesn't share it, and one whose core has no summary", async () => {
    const acme = row("acme");
    const ended = row("ended");
    const older = row("older");
    const shared = answeredSummary({ client: acme, asked: 2 });
    const notShared = answeredSummary({ client: ended, asked: 5 });
    const { container } = await openAdmin("/platform/releases", {
      fetchClientGrid: [acme, ended, older],
      fetchClientSummaries: [
        shared,
        { client: older, state: "older", billing: notLinked },
        notShared.state === "answered"
          ? {
              ...notShared,
              summary: { ...notShared.summary, asked: null, activity: null },
            }
          : notShared,
      ],
      fetchReleases: {
        releases: [],
        older: null,
        channelsOn: {},
        failures: [],
      },
    });
    const sidebar =
      container.querySelector('[data-slot="sidebar"]')?.textContent ?? "";

    expect(sidebar).toContain("2 apps asked for");
  });

  it("says nothing is asked for yet where the table of apps goes, with nothing to act on", async () => {
    const { container, main } = await openAdmin(
      "/connectors",
      frameOf([], [], { fetchConnectorAsks: asksOf([]) })
    );
    const page = container.querySelector("main");
    const heading = page?.querySelector("h1");

    expect({
      title: heading?.textContent,
      nothingAsked: main().includes("No apps requested yet"),
      table: page?.querySelector("table") ?? null,
      // Nothing to act on below its title.
      buttons: [...(page?.querySelectorAll("button") ?? [])].filter(
        (button) => button.closest("header") === null
      ).length,
    }).toStrictEqual({
      title: "Apps asked for",
      nothingAsked: true,
      table: null,
      buttons: 0,
    });
  });

  it("lists every app the companies asked Grasp for once, most asked first, and every company's request leading to it", async () => {
    const acme = row("acme");
    const globex = row("globex");
    // Two companies ask for Exact Online, spelled their own way; one asks
    // for Twinfield first.
    const admins = [
      answeredAdmin({
        client: acme,
        snapshot: {
          ...readySnapshot("Acme"),
          asked: [asked("Twinfield", 9), asked("Exact Online", 4)],
        },
      }),
      answeredAdmin({
        client: globex,
        snapshot: {
          ...readySnapshot("Globex"),
          asked: [asked("exact  online", 2)],
        },
      }),
    ];
    const apps = await openAdmin(
      "/connectors",
      frameOf([acme, globex], admins, { fetchConnectorAsks: asksOf(admins) })
    );
    const table = apps.container.querySelector("main table");
    const rows = [...(table?.querySelectorAll("tbody tr") ?? [])];
    const rowOf = (key: string) =>
      table?.querySelector(`a[href="/connectors?app=${key}"]`)?.closest("tr")
        ?.textContent ?? "";
    const text = table?.textContent ?? "";
    const sidebar =
      apps.container.querySelector('[data-slot="sidebar"]')?.textContent ?? "";
    const company = await openAdmin(
      "/organizations/globex/connectors",
      frameOf([acme, globex], admins, { fetchClientAdmin: admins[1] })
    );

    expect({
      rows: rows.length,
      links: ["exact-online", "twinfield"].map(
        (key) =>
          table?.querySelector(`a[href="/connectors?app=${key}"]`) !== null
      ),
      order: text.indexOf("Exact Online") < text.indexOf("Twinfield"),
      exact: rowOf("exact-online").includes(`${acme.name} and ${globex.name}`),
      twinfield: rowOf("twinfield").includes(acme.name),
      // Each company's requests added up, as the summaries count them.
      sidebar: sidebar.includes("3 apps asked for"),
      nothingAsked: apps.main().includes("No apps requested yet"),
      companyAsked:
        company.container.querySelector(
          'main a[href="/connectors?app=exact-online"]'
        ) !== null,
      companyWords: company.main().includes("Requested from Grasp"),
    }).toStrictEqual({
      rows: 2,
      links: [true, true],
      order: true,
      exact: true,
      twinfield: true,
      sidebar: true,
      nothingAsked: false,
      companyAsked: true,
      companyWords: true,
    });
  });
});

/** A summary whose onboarding and use are as given, the rest nothing begun. */
const summaryWith = (
  client: GridRow,
  onboarding: Partial<AdminSummary["onboarding"]>,
  more: Partial<AdminSummary> = {}
): ClientSummary => {
  const base = answeredSummary({ client });
  if (base.state !== "answered") {
    throw new Error("Expected an answered summary");
  }
  return {
    ...base,
    summary: {
      ...base.summary,
      onboarding: { ...base.summary.onboarding, open: false, ...onboarding },
      ...more,
    },
  };
};

/** How a company uses Grasp, as its summary shares it: 30 days of runs, and 8 weeks of people. */
const used = ({
  done = 0,
  failed = 0,
  people = [],
}: {
  done?: number;
  failed?: number;
  people?: (number | "1–4")[];
}): NonNullable<AdminSummary["activity"]> => ({
  runs: Array.from({ length: 30 }, (_, at) => ({
    day: daysAgo(29 - at).slice(0, 10),
    // Every run on the last day, today: in the last seven days.
    done: at === 29 ? done : 0,
    failed: at === 29 ? failed : 0,
  })),
  workflowsLive: 3,
  appsLive: 2,
  agentsOn: 1,
  activePeople: people.map((count, at) => ({
    week: daysAgo((people.length - 1 - at) * 7).slice(0, 10),
    people: count,
  })),
});

/** One month of what Grasp's AI cost, in all. */
const month = (period: string, micros: number) => ({
  period,
  micros,
  byFeature: [],
  byModel: [],
});

/** What Grasp's AI cost on its keys: each organization's, none in all unless given. */
const spendOf = (
  byOrganization: PlatformSpend["byOrganization"],
  months: { thisMonth?: number; lastMonth?: number } = {}
): PlatformSpend => ({
  thisMonth: month("2026-11", months.thisMonth ?? 0),
  lastMonth: month("2026-10", months.lastMonth ?? 0),
  byOrganization,
  organizations: byOrganization.length,
  unread: [],
});

/** The text of Home's figure labelled `label`. */
const figureOf = (root: Element, label: string): string =>
  [...root.querySelectorAll('[aria-label="Organization summary"] *')].find(
    (element) => element.textContent === label
  )?.parentElement?.parentElement?.textContent ?? "";

describe("Home", () => {
  it("says how every organization stands from its summary alone, each row opening it, and reads no organization's snapshot", async () => {
    const live = row("live", { name: "Live Co" });
    const talking = row("talking", { name: "Talking Co" });
    const down = row("down", { name: "Down Co" });
    const waiting = row("waiting", {
      name: "Waiting Co",
      status: "provisioning",
      hostname: null,
    });
    const older = row("older", { name: "Older Co" });
    const { container, calls } = await openAdmin("/", {
      fetchClientGrid: [live, talking, down, waiting, older],
      fetchClientSummaries: [
        summaryWith(
          live,
          {
            stage: "open",
            open: true,
            known: 86,
            openedAt: daysAgo(21),
          },
          { activity: used({ done: 40, failed: 3, people: [6, 8, 7] }) }
        ),
        summaryWith(
          talking,
          { stage: "interviews", day: 4, days: 14, known: 30, told: true },
          { activity: used({ people: ["1–4", "1–4", 0] }) }
        ),
        { client: down, state: "unreachable", billing: notLinked },
        { client: waiting, state: "not_deployed" },
        { client: older, state: "older", billing: notLinked },
      ],
      fetchPlatformSpend: null,
    });
    const rowOf = (id: string) => rowText(container, id);
    const downLinks = container.querySelectorAll(
      'main [aria-labelledby="home-organizations"] a[href="/organizations/down/monitoring"]'
    );
    expect(downLinks).toHaveLength(2);
    const [tableLink, cardLink] = downLinks;
    const description = cardLink?.getAttribute("aria-describedby");
    expect(
      container.querySelector(`[id="${description}"]`)?.textContent
    ).toContain("Check Monitoring");
    const downRow = tableLink?.closest("tr")?.textContent ?? "";

    expect({
      title: container.querySelector("main h1")?.textContent,
      live: [
        "Live",
        "For 21 days",
        "3 workflows live",
        "43 runs",
        "3 failed",
        "8 active last week",
      ].map((text) => rowOf("live").includes(text)),
      talking: [
        "Interviews",
        "Day 4 of 14",
        "30% knowledge (target 80%)",
        "No finished runs",
        "1–4 active last week",
      ].map((text) => rowOf("talking").includes(text)),
      down: ["Unreachable", "Workspace unavailable", "Check Monitoring"].map(
        (text) => downRow.includes(text)
      ),
      waiting: ["Provisioning", "Not deployed yet"].map((text) =>
        rowOf("waiting").includes(text)
      ),
      older: ["Update required"].map((text) => rowOf("older").includes(text)),
      figures: {
        live: figureOf(container, "Live workspaces"),
        onboarding: figureOf(container, "Onboarding"),
        ai: figureOf(container, "AI spend (USD, month to date)"),
      },
      snapshots: calls.filter(({ fn }) => fn.startsWith("fetchClientAdmin"))
        .length,
    }).toStrictEqual({
      title: "Home",
      live: [true, true, true, true, true, true],
      talking: [true, true, true, true, true],
      down: [true, true, true],
      waiting: [true, true],
      older: [true],
      figures: {
        // Down and Older aren't read; Waiting is still being set up.
        live: "Live workspaces1 of 52 unavailable",
        onboarding: "Onboarding2None at risk",
        ai: "AI spend (USD, month to date)UnavailableCouldn’t load spend data",
      },
      snapshots: 0,
    });
  });

  it("says an organization is at risk when its interviews closed short, or three quarters of their days are gone with less known than an even pace gives", async () => {
    const companies: [string, Partial<AdminSummary["onboarding"]>][] = [
      // 11 of 14 days gone: an even pace towards 80% gives 63% by now.
      ["behind", { stage: "interviews", day: 11, days: 14, known: 40 }],
      // 10 of 14: not three quarters yet.
      ["early", { stage: "interviews", day: 10, days: 14, known: 10 }],
      // 11 of 14 with 70% known: ahead of the pace.
      ["ahead", { stage: "interviews", day: 11, days: 14, known: 70 }],
      // Over at 55% of 80%: core's `ready` is true once they are over.
      ["short", { stage: "waiting", known: 55, ready: true }],
      ["ready", { stage: "waiting", known: 85, ready: true }],
    ];
    const { container } = await openAdmin("/", {
      fetchClientGrid: companies.map(([id]) => row(id)),
      fetchClientSummaries: companies.map(([id, onboarding]) =>
        summaryWith(row(id), { told: true, ...onboarding })
      ),
      fetchPlatformSpend: null,
    });
    const state = (id: string) =>
      container
        .querySelector(`main table a[href="/organizations/${id}"]`)
        ?.closest("tr")
        ?.querySelectorAll("td")[0]?.textContent ?? "";

    expect({
      states: companies.map(([id]) => state(id)),
      onboarding: figureOf(container, "Onboarding"),
    }).toStrictEqual({
      states: [
        "At riskDay 11 of 14",
        "InterviewsDay 10 of 14",
        "InterviewsDay 11 of 14",
        "At riskClosed at 55% of 80%",
        "Waiting to openThreshold reached",
      ],
      onboarding: "Onboarding52 at risk",
    });
  });

  it("says how a company uses Grasp only while it lets Grasp's staff in: with staff access off, says so", async () => {
    const sharing = row("sharing", { name: "Sharing Co" });
    const ended = row("ended", { name: "Ended Co" });
    const { container } = await openAdmin("/", {
      fetchClientGrid: [sharing, ended],
      fetchClientSummaries: [
        summaryWith(
          sharing,
          { stage: "open", open: true, openedAt: daysAgo(3) },
          { activity: used({ done: 12, people: [0, 9, 2] }) }
        ),
        summaryWith(
          ended,
          { stage: "open", open: true, openedAt: daysAgo(3) },
          { staffAccess: "off", activity: null, asked: null }
        ),
      ],
      fetchPlatformSpend: null,
    });

    // Below 84rem each is a card: the same words.
    const cards =
      container.querySelector('main ul[aria-label="Organizations"]')
        ?.textContent ?? "";

    expect({
      cards: [
        cards.includes("12 runs · 9 active last week"),
        cards.includes("Progress 3 workflows live, 2 Apps, 1 agent on"),
        cards.includes("Activity Staff access off"),
      ],
      sharing: ["3 workflows live", "12 runs", "9 active last week"].map(
        (text) => rowText(container, "sharing").includes(text)
      ),
      ended: rowText(container, "ended").match(/Staff access off/gu)?.length,
      endedCounts: ["workflows live", "runs", "active last week"].some((text) =>
        rowText(container, "ended").includes(text)
      ),
    }).toStrictEqual({
      cards: [true, true, true],
      sharing: [true, true, true],
      ended: 2,
      endedCounts: false,
    });
  });

  it("says how each organization's platform runs, and when core hasn't counted last week's people yet", async () => {
    const open = { stage: "open", open: true, openedAt: daysAgo(5) } as const;
    const failed = row("failed", {
      rollout: {
        failed: { releaseId: "2026.11.20-1", error: null },
        retried: null,
        behind: 0,
        channelStopped: null,
      },
    });
    const behind = row("behind", {
      rollout: { failed: null, retried: null, behind: 2, channelStopped: null },
    });
    const rows = [row("unread"), row("again"), failed, behind, row("fine")];
    const connectors: Record<string, AdminSummary["connectors"]> = {
      unread: null,
      again: { works: 1, again: 2 },
    };
    const { container } = await openAdmin("/", {
      fetchClientGrid: rows,
      fetchClientSummaries: rows.map((client) =>
        summaryWith(client, open, {
          connectors: Object.hasOwn(connectors, client.id)
            ? (connectors[client.id] ?? null)
            : { works: 1, again: 0 },
          // One week counted: the release that counts them is a week old.
          activity: used({ people: [7] }),
        })
      ),
      fetchPlatformSpend: null,
    });
    const health = (id: string) =>
      container
        .querySelector(`main table a[href="/organizations/${id}"]`)
        ?.closest("tr")
        ?.querySelectorAll("td")[2]?.textContent;

    expect({
      health: rows.map(({ id }) => health(id)),
      people: rowText(container, "fine").includes("Activity pending"),
    }).toStrictEqual({
      health: [
        "Connectors unavailable",
        "2 connectors need sign-in",
        "Last deploy failed",
        "2 releases behind",
        "Running",
      ],
      people: true,
    });
  });

  it("lists what needs Grasp as rows that open where each is settled, every organization's first before any one's next, and the rest in the Inbox", async () => {
    const failing = row("failing", {
      name: "Failing",
      rollout: {
        failed: { releaseId: "2026.11.20-1", error: null },
        retried: null,
        behind: 0,
        channelStopped: null,
      },
    });
    const birch = row("birch", { name: "Birch" });
    const cobalt = row("cobalt", { name: "Cobalt" });
    const needs: AdminSummary["needs"] = [
      { kind: "go", count: 1 },
      { kind: "lead", count: 2 },
      { kind: "read", count: 1 },
    ];
    const { container } = await openAdmin("/", {
      fetchClientGrid: [failing, birch, cobalt],
      fetchClientSummaries: [failing, birch, cobalt].map((client) =>
        summaryWith(client, { stage: "waiting", ready: true }, { needs })
      ),
      fetchPlatformSpend: null,
    });
    const list = container.querySelector('[aria-label="Open items"]');
    const items = [...(list?.querySelectorAll("a") ?? [])].map((link) => [
      link.textContent ?? "",
      link.getAttribute("href"),
    ]);

    expect({
      first: items.slice(0, 3).map(([text]) => text),
      hrefs: items.slice(0, 4).map(([, href]) => href),
      shown: items.length,
      more: container
        .querySelector("main")
        ?.textContent?.includes("4 more in the inbox."),
      inbox: container.querySelector(
        '[aria-labelledby="home-needs"] a[href="/inbox"]'
      )?.textContent,
      needs: figureOf(container, "Open items"),
    }).toStrictEqual({
      first: [
        expect.stringContaining("Deployment of 2026.11.20-1 failed"),
        // Birch's and Cobalt's, as their links say (hrefs).
        "Ready to open",
        "Ready to open",
      ],
      hrefs: [
        "/organizations/failing/setup",
        "/organizations/birch/steps",
        "/organizations/cobalt/steps",
        "/organizations/failing/steps",
      ],
      shown: 6,
      more: true,
      inbox: "Open inbox",
      needs: "Open items13across 3 of 3 organizations",
    });
  });

  it("says what Grasp's AI cost this month against last, and each organization's use of it against its limit", async () => {
    const near = row("near", { name: "Near Co" });
    const own = row("own", { name: "Own Co" });
    const old = row("old", { name: "Old Co" });
    const { container } = await openAdmin("/", {
      fetchClientGrid: [near, own, old],
      fetchClientSummaries: [near, own, old].map((client) =>
        summaryWith(client, { stage: "open", open: true, openedAt: daysAgo(9) })
      ),
      fetchPlatformSpend: {
        ...spendOf(
          [
            {
              clientId: "near",
              name: "Near Co",
              // Its own AI, and $30 of transcription.
              thisMonth: 221_000_000,
              lastMonth: 42_000_000,
              graspAi: { spent: 191_000_000, limit: 200_000_000 },
            },
            {
              clientId: "own",
              name: "Own Co",
              thisMonth: 0,
              lastMonth: 0,
              graspAi: null,
            },
          ],
          { thisMonth: 221_000_000, lastMonth: 100_000_000 }
        ),
        // Its core didn't answer what AI cost.
        unread: [{ clientId: "old", name: "Old Co" }],
      },
    });

    expect({
      figure: figureOf(container, "AI spend (USD, month to date)"),
      near: ["$221 total", "Requests $191 of $200 budget", "Near limit"].every(
        (text) => rowText(container, "near").includes(text)
      ),
      own: rowText(container, "own").includes("Limit unavailable"),
      old: rowText(container, "old").includes("Unavailable"),
    }).toStrictEqual({
      figure:
        "AI spend (USD, month to date)$221$100 last month · 1 near limit · 1 not counted",
      near: true,
      own: true,
      old: true,
    });
  });

  it("reads what Grasp's AI cost once Home is opened after a link to it was pointed at, never saying it couldn't be read", async () => {
    const live = row("live");
    const { router, container } = await openAdmin("/platform/releases", {
      fetchClientGrid: [live],
      fetchClientSummaries: [
        summaryWith(live, { stage: "open", open: true, openedAt: daysAgo(2) }),
      ],
      fetchReleases: {
        releases: [],
        older: null,
        channelsOn: {},
        failures: [],
      },
      fetchPlatformSpend: spendOf([], { thisMonth: 12_000_000 }),
    });
    await act(async () => {
      await router.preloadRoute({ to: "/" });
    });
    await act(async () => {
      await router.navigate({ to: "/" });
    });
    await settle();

    expect(figureOf(container, "AI spend (USD, month to date)")).toBe(
      "AI spend (USD, month to date)$12$0 last month"
    );
  });

  it("shows every organization while what Grasp's AI cost is still being read, that alone said to be reading", async () => {
    const live = row("live", { name: "Live Co" });
    const held = Promise.withResolvers<null>();
    const { container } = await openAdmin(
      "/",
      {
        fetchClientGrid: [live],
        fetchClientSummaries: [
          summaryWith(live, {
            stage: "open",
            open: true,
            openedAt: daysAgo(4),
          }),
        ],
        // Every core is still being asked: never answered here.
        fetchPlatformSpend: async () => await held.promise,
      },
      { rest: false }
    );
    await until(() => rowText(container, "live") !== "");

    expect({
      row: rowText(container, "live").includes("Loading…"),
      live: figureOf(container, "Live workspaces"),
      // Its label over a placeholder: no figure yet.
      ai: container
        .querySelector('[aria-label="Organization summary"]')
        ?.textContent?.endsWith("AI spend (USD, month to date)"),
    }).toStrictEqual({
      row: true,
      live: "Live workspaces1 of 1organization",
      ai: true,
    });
  });

  it("says plainly when there is nothing: no organizations yet, and nothing that needs Grasp", async () => {
    const empty = await openAdmin("/", { fetchPlatformSpend: null });
    const emptyMain = empty.main();
    const down = row("unreachable");
    const unavailable = await openAdmin("/", {
      fetchClientGrid: [down],
      fetchClientSummaries: [
        { client: down, state: "unreachable", billing: notLinked },
      ],
      fetchPlatformSpend: null,
    });
    expect(figureOf(unavailable.container, "Open items")).toContain(
      "Partial count"
    );
    expect(unavailable.main()).toContain("No items in the available summaries");
    expect(unavailable.main()).toContain("1 organization couldn’t be reached.");
    const calm = row("calm");
    const quiet = await openAdmin("/", {
      fetchClientGrid: [calm],
      fetchClientSummaries: [
        summaryWith(calm, { stage: "open", open: true, openedAt: null }),
      ],
      fetchPlatformSpend: null,
    });

    expect({
      none: emptyMain.includes("No organizations yet"),
      nothing: quiet.main().includes("Nothing needs attention"),
      next: rowText(quiet.container, "calm").includes("No action needed"),
    }).toStrictEqual({ none: true, nothing: true, next: true });
  });
});

/** The names of the organizations Home's table lists, in its order. */
const tableNames = (root: Element): string[] =>
  [...root.querySelectorAll('main table a[href^="/organizations/"]')].map(
    (link) => link.textContent ?? ""
  );

/** What the directory says of how many it shows. */
const tallyOf = (root: Element): string =>
  root.querySelector('main [aria-labelledby="home-organizations"] output')
    ?.textContent ?? "";

/** The button in Home's main part whose words are `words`. */
const buttonOf = (root: Element, words: string): HTMLElement | undefined =>
  [...root.querySelectorAll<HTMLElement>("main button")].find(
    (button) => button.textContent?.trim() === words
  );

const press = async (element: HTMLElement | undefined) => {
  await act(() => {
    element?.click();
  });
  await settle();
};

/** Sets `control`'s value as a person types it, through its own setter. */
const typeInto = async (control: HTMLInputElement | null, value: string) => {
  await act(() => {
    if (control === null) {
      return;
    }
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(control, value);
    control.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};

/** Opens the Choice named `label` and picks `option` in its menu. */
const choose = async (root: Element, label: string, option: string) => {
  await press(
    [...root.querySelectorAll<HTMLElement>("main button")].find(
      (button) =>
        button.getAttribute("aria-label")?.startsWith(`${label}:`) === true
    )
  );
  await press(
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (item) => item.textContent?.trim() === option
    )
  );
};

describe("Home's priorities and directory", () => {
  it("puts what is blocked above everything, each organization a link to where it is fixed, and leaves out what only needs a look", async () => {
    const down = row("down", { name: "Down Co" });
    const stuck = row("stuck", {
      name: "Stuck Co",
      status: "provisioning",
      hostname: null,
      setup: { state: "needs_attention", reason: "needs_person" },
    });
    const failed = row("failed", {
      name: "Failed Co",
      rollout: {
        failed: { releaseId: "2026.11.20-1", error: null },
        retried: null,
        behind: 0,
        channelStopped: null,
      },
    });
    const behind = row("behind", {
      name: "Behind Co",
      rollout: { failed: null, retried: null, behind: 1, channelStopped: null },
    });
    const open = { stage: "open", open: true, openedAt: daysAgo(5) } as const;
    const { container } = await openAdmin("/", {
      fetchClientGrid: [down, stuck, failed, behind],
      fetchClientSummaries: [
        { client: down, state: "unreachable", billing: notLinked },
        { client: stuck, state: "not_deployed" },
        summaryWith(failed, open),
        summaryWith(behind, open),
      ],
      fetchPlatformSpend: null,
    });
    const main = container.querySelector("main");
    const alert = main?.querySelector(
      '[aria-label="Organizations with workspace issues"]'
    );

    expect({
      title: main?.textContent?.includes("Workspace issues at 3 organizations"),
      links: [...(alert?.querySelectorAll("a") ?? [])].map((link) => [
        link.textContent,
        link.getAttribute("href"),
      ]),
      // Before the figures, in the order the page is read.
      order: [
        ...(main?.querySelectorAll(
          '[aria-label="Organizations with workspace issues"], [aria-label="Organization summary"]'
        ) ?? []),
      ].map((part) => part.getAttribute("aria-label")),
    }).toStrictEqual({
      title: true,
      links: [
        ["Down Co: Unreachable", "/organizations/down/monitoring"],
        ["Failed Co: Last deploy failed", "/organizations/failed/setup"],
        ["Stuck Co: Setup needs attention", "/organizations/stuck/setup"],
      ],
      order: ["Organizations with workspace issues", "Organization summary"],
    });
  });

  it("finds an organization by its name or address, says how many are shown, and clears a search that finds none in one press", async () => {
    const companies = ["birch", "cobalt", "aspen"].map((id) =>
      row(id, { name: `${id[0]?.toUpperCase()}${id.slice(1)} BV` })
    );
    const { container } = await openAdmin("/", {
      fetchClientGrid: companies,
      fetchClientSummaries: companies.map((client) =>
        summaryWith(client, { stage: "open", open: true, openedAt: null })
      ),
      fetchPlatformSpend: null,
    });
    const listed = () => tableNames(container);
    const search = container.querySelector<HTMLInputElement>(
      'main input[aria-label="Search organizations"]'
    );
    await press(buttonOf(container, "Find organization"));
    expect(document.activeElement).toBe(search);
    await typeInto(search, "cobalt.grasp");
    const byAddress = { names: listed(), tally: tallyOf(container) };
    await typeInto(search, "BIRCH");
    const byName = listed();
    // The search's own clear button empties it.
    await press(
      container.querySelector<HTMLElement>(
        'main button[aria-label="Clear search"]'
      ) ?? undefined
    );
    const cleared = { names: listed().length, search: search?.value };
    await typeInto(search, "nothing like it");
    const none = {
      table: container.querySelector("main table") !== null,
      said: container
        .querySelector("main")
        ?.textContent?.includes("No organization matches"),
    };
    await press(buttonOf(container, "Show every organization"));

    expect({
      byAddress,
      byName,
      cleared,
      none,
      back: {
        names: listed(),
        search: search?.value,
        tally: tallyOf(container),
      },
    }).toStrictEqual({
      byAddress: { names: ["Cobalt BV"], tally: "1 of 3 organizations" },
      byName: ["Birch BV"],
      cleared: { names: 3, search: "" },
      none: { table: false, said: true },
      back: {
        names: ["Aspen BV", "Birch BV", "Cobalt BV"],
        search: "",
        tally: "3 organizations",
      },
    });
  });

  it("narrows the directory to one kind in a press, each filter saying how many it holds, and orders it as chosen", async () => {
    const live = row("live", { name: "Live Co" });
    const busy = row("busy", { name: "Busy Co" });
    const talking = row("talking", { name: "Talking Co" });
    const down = row("down", { name: "Down Co" });
    const open = { stage: "open", open: true, openedAt: daysAgo(5) } as const;
    const { container } = await openAdmin("/", {
      fetchClientGrid: [live, busy, talking, down],
      fetchClientSummaries: [
        summaryWith(live, open, { activity: used({ done: 2, failed: 1 }) }),
        summaryWith(busy, open, {
          activity: used({ done: 30, failed: 0 }),
          needs: [{ kind: "read", count: 2 }],
        }),
        summaryWith(talking, {
          stage: "interviews",
          day: 2,
          days: 14,
          told: true,
        }),
        { client: down, state: "unreachable", billing: notLinked },
      ],
      fetchPlatformSpend: null,
    });
    const filters = () =>
      [
        ...(container
          .querySelector('main [aria-label="Show"]')
          ?.querySelectorAll("button") ?? []),
      ].map((button) => button.textContent);
    const offered = filters();
    await choose(container, "Filter organizations", "Live (2)");
    expect(tableNames(container)).toStrictEqual(["Busy Co", "Live Co"]);
    await choose(container, "Filter organizations", "All (4)");
    await press(buttonOf(container, "Live 2"));
    const liveOnly = {
      names: tableNames(container),
      tally: tallyOf(container),
    };
    // Pressed again, the filter goes back to every organization.
    await press(buttonOf(container, "Live 2"));
    const all = tableNames(container);
    await choose(container, "Order", "Most finished runs (7 days)");
    const byRuns = tableNames(container);
    await choose(container, "Order", "Most failed runs (7 days)");
    const byFailed = tableNames(container);

    expect({ offered, liveOnly, all, byRuns, byFailed }).toStrictEqual({
      // Blocked and At risk hold none, so they aren't offered.
      offered: [
        "All 4",
        "With open items 1",
        "Workspace issues 1",
        "Onboarding 1",
        "Live 2",
        "Unavailable 1",
      ],
      liveOnly: {
        names: ["Busy Co", "Live Co"],
        tally: "2 of 4 organizations",
      },
      // Most pressing first: what is blocked, then by standing.
      all: ["Down Co", "Talking Co", "Busy Co", "Live Co"],
      // Those that don't share their runs last.
      byRuns: ["Busy Co", "Live Co", "Talking Co", "Down Co"],
      byFailed: ["Live Co", "Busy Co", "Talking Co", "Down Co"],
    });
  });

  it("keeps the chart and failure ranking on one UTC window as cached summaries roll over", async () => {
    const acme = row("acme");
    const prior = row("prior");
    const open = { stage: "open", open: true, openedAt: daysAgo(40) } as const;
    const yesterday = used({ failed: 80 });
    yesterday.runs = yesterday.runs.map((run, at) => ({
      ...run,
      day: daysAgo(30 - at).slice(0, 10),
    }));
    const { container } = await openAdmin("/", {
      fetchClientGrid: [acme, prior],
      fetchClientSummaries: [
        summaryWith(acme, open, { activity: used({ done: 9, failed: 1 }) }),
        summaryWith(prior, open, { activity: yesterday }),
      ],
      fetchPlatformSpend: null,
    });
    const part = container.querySelector('[aria-labelledby="home-runs"]');
    expect(part?.textContent).toContain("9 completed, 1 failed");
    expect(part?.textContent).toContain("1 of 2 organizations reporting");
    expect(
      part?.querySelectorAll('[aria-label="Most failed runs"] a')
    ).toHaveLength(1);
    expect(
      part
        ?.querySelector('[aria-label="Most failed runs"] a')
        ?.getAttribute("href")
    ).toBe("/organizations/acme#runs");
  });

  it("does not mistake missing outcomes for no workflow starts", async () => {
    const acme = row("acme");
    const { container } = await openAdmin("/", {
      fetchClientGrid: [acme],
      fetchClientSummaries: [
        summaryWith(
          acme,
          { stage: "open", open: true, openedAt: daysAgo(2) },
          { activity: used({}) }
        ),
      ],
      fetchPlatformSpend: null,
    });
    expect(
      container.querySelector('[aria-labelledby="home-runs"]')?.textContent
    ).toContain("No completed or failed runs started in the last 30 days.");
  });

  it("shows workflow runs over the last 30 or 7 days, out of the organizations that share them, and where most failed", async () => {
    const acme = row("acme", { name: "Acme" });
    const globex = row("globex", { name: "Globex" });
    const ended = row("ended", { name: "Ended" });
    const open = { stage: "open", open: true, openedAt: daysAgo(40) } as const;
    // Acme's runs: 10 done and 2 failed today, 20 done and 4 failed 20 days ago.
    const acmeRuns = used({ done: 10, failed: 2 });
    acmeRuns.runs = acmeRuns.runs.map((day, at) =>
      at === 9 ? { ...day, done: 20, failed: 4 } : day
    );
    const { container } = await openAdmin("/", {
      fetchClientGrid: [acme, globex, ended],
      fetchClientSummaries: [
        summaryWith(acme, open, { activity: acmeRuns }),
        summaryWith(globex, open, { activity: used({ done: 5, failed: 1 }) }),
        summaryWith(ended, open, { staffAccess: "off", activity: null }),
      ],
      fetchPlatformSpend: null,
    });
    const part = () =>
      container.querySelector('main [aria-labelledby="home-runs"]');
    const failing = () =>
      [
        ...(part()?.querySelectorAll('[aria-label="Most failed runs"] a') ??
          []),
      ].map((link) => [
        // Its name, and what it is described by, as a screen reader hears it.
        `${link.textContent ?? ""}: ${
          document.querySelector(
            `[id="${link.getAttribute("aria-describedby") ?? ""}"]`
          )?.textContent ?? ""
        }`,
        link.getAttribute("href"),
      ]);
    const thirty = {
      line: part()?.textContent?.includes(
        "35 completed, 7 failed (16.7% of finished runs). Last 30 days by UTC start date. 2 of 3 organizations reporting."
      ),
      failing: failing(),
    };
    await press(buttonOf(container, "7 days"));

    expect({
      thirty,
      seven: {
        line: part()?.textContent?.includes(
          "15 completed, 3 failed (16.7% of finished runs). Last 7 days by UTC start date."
        ),
        failing: failing(),
      },
    }).toStrictEqual({
      thirty: {
        line: true,
        failing: [
          ["Acme: 6 of 36 finished runs failed", "/organizations/acme#runs"],
          ["Globex: 1 of 6 finished runs failed", "/organizations/globex#runs"],
        ],
      },
      seven: {
        line: true,
        failing: [
          [
            "Acme: 2 of 12 finished runs failed",
            "/organizations/acme?runDays=7#runs",
          ],
          [
            "Globex: 1 of 6 finished runs failed",
            "/organizations/globex?runDays=7#runs",
          ],
        ],
      },
    });
  });
});

describe("an organization's page and a new one", () => {
  it("counts an organization's days to its own plan over its page", async () => {
    const company = row("company");
    const admin = answeredAdmin({
      client: company,
      snapshot: toldSnapshot("Company", {
        days: 21,
        daysIn: 3,
        leadTalked: true,
      }),
    });
    const { container } = await openAdmin(
      "/organizations/company",
      frameOf([company], [], { fetchClientAdmin: admin })
    );

    // Over its page, under its title, on every section.
    expect(container.querySelector("main")?.textContent).toMatch(
      /Day \d+ of 21/u
    );
  });

  it("opens an organization the admin knows, even one named like one of the admin's places", async () => {
    const acme = row("acme");
    // Named like one of the admin's sections, and still its own page.
    const platform = row("platform", {
      status: "provisioning",
      hostname: null,
    });
    const answers = frameOf([acme, platform], [], {
      fetchClientAdmin: (data: unknown) =>
        JSON.stringify(data).includes("platform")
          ? unread(platform, "not_deployed")
          : answeredAdmin({ client: acme }),
      fetchClientSetup: null,
      fetchClientHosting: null,
      fetchProvisioningProgress: null,
      fetchClientAiStatus: null,
    });
    const known = await openAdmin("/organizations/acme", answers);
    const knownTitle = known.container.querySelector("main h1")?.textContent;
    const named = await openAdmin("/organizations/platform", answers);

    expect({
      known: knownTitle,
      named: named.container.querySelector("main h1")?.textContent,
    }).toStrictEqual({ known: acme.name, named: platform.name });
  });

  it("offers to add an organization from Home, asking its name, web address, email domain, first admin and hosting", async () => {
    const overview = await openAdmin("/", frameOf([], []));
    const link =
      overview.container.querySelector('a[href="/new-organization"]') !== null;
    const { container, main } = await openAdmin(
      "/new-organization",
      frameOf([], [], { fetchCreateOptions: { clientDomain: "grasp.test" } })
    );

    expect({
      link,
      title: container.querySelector("main h1")?.textContent,
      labels: [
        "Name",
        "Web address",
        "Organization email domain",
        "First admin's email",
        "Grasp Cloud",
        "On-premises",
        "Keep data in the EU",
      ].map((text) => main().includes(text)),
      // Its platform's domain after the web address.
      suffix: main().includes(".grasp.test"),
    }).toStrictEqual({
      link: true,
      title: "New organization",
      labels: [true, true, true, true, true, true, true],
      suffix: true,
    });
  });
});
