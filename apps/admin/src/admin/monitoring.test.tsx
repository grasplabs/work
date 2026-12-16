// @vitest-environment happy-dom
import type { MonitoringRead } from "@grasp-os/shared/deployer/monitoring";
import { describe, expect, it } from "vite-plus/test";

import { emptyAdminSnapshot } from "../../../deployer/test/snapshots.ts";
import {
  answeredAdmin,
  gridRow,
  openAdmin,
  sectionReads,
} from "../../test/app.tsx";
import { rowsOf } from "./cloudflare-prices.ts";
import { timeTicks } from "./monitoring.tsx";

// An organization's Monitoring as the browser shows it, from what the
// Worker answers (apps/deployer/test/monitoring.test.ts: what it reads of
// Cloudflare).

const acme = gridRow({ id: "acme", name: "Acme" });

const hours = ["2026-12-05T10:00:00Z", "2026-12-05T11:00:00Z"];

/** A week of Acme's, two hours with use in them, every dataset read: `more` sets what a test needs. */
const readOf = (more: Partial<MonitoringRead> = {}): MonitoringRead => ({
  period: "week",
  since: "2026-11-28T12:00:00.000Z",
  until: "2026-12-05T11:59:59.000Z",
  bucket: "hour",
  buckets: hours,
  scripts: 2,
  databaseNames: ["grasp-os-core"],
  storeNames: ["grasp-os-files"],
  workers: {
    state: "read",
    value: [
      {
        at: hours[0] ?? "",
        worker: "core",
        status: "success",
        requests: 150_000,
        errors: 0,
        subrequests: 300_000,
        cpuMs: 1_000_000,
      },
      {
        at: hours[1] ?? "",
        worker: "core",
        status: "scriptThrewException",
        requests: 600,
        errors: 600,
        subrequests: 0,
        cpuMs: 6000,
      },
      {
        at: hours[1] ?? "",
        worker: "connect",
        status: "success",
        requests: 30_000,
        errors: 0,
        subrequests: 60_000,
        cpuMs: 120_000,
      },
    ],
  },
  speed: {
    state: "read",
    value: hours.flatMap((at) => [
      { at, worker: "core" as const, wallP50: 60, wallP99: 1900 },
      { at, worker: "connect" as const, wallP50: 400, wallP99: 11_700 },
    ]),
  },
  workerSpeed: {
    state: "read",
    value: [
      { worker: "core", cpuP50: 7, wallP50: 64, wallP99: 1900 },
      { worker: "connect", cpuP50: 7, wallP50: 400, wallP99: 11_700 },
    ],
  },
  previous: {
    state: "read",
    value: { requests: 100_000, errors: 100, coreWallP50: 60 },
  },
  objects: {
    state: "read",
    value: [
      {
        at: hours[0] ?? "",
        worker: "core",
        kind: "ChatSession",
        requests: 400_000,
      },
    ],
  },
  objectUse: {
    state: "read",
    value: [
      {
        at: hours[0] ?? "",
        worker: "core",
        kind: "ChatSession",
        gbSeconds: 20_000,
        activeMs: 3_600_000,
        rowsRead: 100_000_000,
        rowsWritten: 2_000_000,
      },
      // A class of one name on both Workers: two kinds, named apart.
      {
        at: hours[0] ?? "",
        worker: "core",
        kind: "Clock",
        gbSeconds: 100,
        activeMs: 600_000,
        rowsRead: 0,
        rowsWritten: 0,
      },
      {
        at: hours[0] ?? "",
        worker: "connect",
        kind: "Clock",
        gbSeconds: 50,
        activeMs: 300_000,
        rowsRead: 0,
        rowsWritten: 0,
      },
    ],
  },
  objectStorage: {
    state: "read",
    value: [
      {
        at: hours[1] ?? "",
        worker: "core",
        kind: "ChatSession",
        bytes: 1_400_000_000,
      },
    ],
  },
  databases: { state: "unread" },
  databaseSize: {
    state: "read",
    value: [
      { at: hours[1] ?? "", database: "grasp-os-core", bytes: 252_000_000 },
    ],
  },
  fileStorage: {
    state: "read",
    value: [
      {
        at: hours[1] ?? "",
        store: "grasp-os-files",
        bytes: 5_900_000_000,
        objects: 5300,
      },
    ],
  },
  fileOperations: { state: "read", value: [] },
  ...more,
});

/** Acme's Monitoring at `search`, the Worker answering `read`. */
const openMonitoring = async (read: MonitoringRead | null, search = "") =>
  await openAdmin(`/organizations/acme/monitoring${search}`, {
    ...sectionReads,
    fetchClientGrid: [acme],
    fetchClientAdmin: answeredAdmin({
      client: acme,
      snapshot: emptyAdminSnapshot("Acme"),
    }),
    fetchMonitoring: read,
  });

/** The figure labelled `label`, as its words read: label, value, then its change. */
const figureOf = (root: Element, label: string): string =>
  [...root.querySelectorAll('[data-slot="stat"]')]
    .map((stat) => stat.textContent ?? "")
    .find((words) => words.startsWith(label)) ?? "";

/** The part headed `title`, as its words read. */
const partOf = (root: Element, title: string): string =>
  [...root.querySelectorAll("main section")].find(
    (part) => part.querySelector("h2")?.textContent === title
  )?.textContent ?? "";

/** The rows of the first table in the part headed `title`, each its cells' words. */
const tableOf = (root: Element, title: string): string[][] =>
  [
    ...([...root.querySelectorAll("main section")]
      .find((part) => part.querySelector("h2")?.textContent === title)
      ?.querySelector("table")
      ?.querySelectorAll("tbody tr") ?? []),
  ].map((row) =>
    [...row.querySelectorAll("th, td")].map((cell) => cell.textContent ?? "")
  );

describe("an organization's Monitoring", () => {
  it("sums up its requests, failures, time to answer and estimate, each against the period before, short", async () => {
    const { container, calls } = await openMonitoring(readOf());

    expect({
      asked: calls
        .filter(({ fn }) => fn === "fetchMonitoring")
        .map(({ data }) => data),
      requests: figureOf(container, "Requests"),
      failed: figureOf(container, "Failed requests"),
      speed: figureOf(container, "Core response time"),
      cost: figureOf(container, "Estimated cost").startsWith("Estimated cost$"),
    }).toStrictEqual({
      asked: [{ clientId: "acme", period: "week" }],
      requests: "Requests181KUp from 100K in the previous 7 days",
      failed: "Failed requests0.3%Up from 0.1% in the previous 7 days",
      speed:
        "Core response time64 msMedian · up from 60 ms in the previous 7 days",
      cost: true,
    });
  });

  it("says the span it read in UTC and which figures Cloudflare couldn't give, and leads to what is worth a look", async () => {
    const quiet = await openMonitoring(
      readOf({
        databases: { state: "read", value: [] },
        previous: {
          state: "read",
          value: { requests: 200_000, errors: 700, coreWallP50: 64 },
        },
      })
    );
    const calm = {
      span: quiet
        .main()
        .includes(
          "Sat 28 Nov, 12:00 to Sat 5 Dec, 11:59 UTC. All metrics loaded."
        ),
      flagged: quiet.container.textContent.includes("Attention needed"),
    };

    const { container } = await openMonitoring(
      readOf({
        workers: {
          state: "read",
          value: [
            ...(rowsOf(readOf().workers) ?? []),
            {
              at: hours[1] ?? "",
              worker: "connect",
              status: "exceededMemory",
              requests: 40,
              errors: 40,
              subrequests: 0,
              cpuMs: 0,
            },
          ],
        },
        previous: {
          state: "read",
          value: { requests: 100_000, errors: 100, coreWallP50: 50 },
        },
      })
    );
    const alert = container.querySelector(
      '[role="alert"], [data-slot="alert"]'
    );

    expect({
      calm,
      coverage: container.textContent.includes(
        "Loaded 10 of 11 metric sets. Unavailable from Cloudflare right now: D1 queries and rows."
      ),
      flags: [...(alert?.querySelectorAll("li") ?? [])].map((line) => ({
        says: line.textContent,
        to: line.querySelector("a")?.getAttribute("href"),
      })),
    }).toStrictEqual({
      calm: { span: true, flagged: false },
      coverage: true,
      flags: [
        {
          says: "0.4% of requests failed (640 of 181K), up from 0.1% in the previous 7 days. View requests and errors",
          to: "#requests",
        },
        {
          says: "40 requests exceeded the memory limit. View requests and errors",
          to: "#requests",
        },
        {
          says: "Core median response time is 64 ms, up from 50 ms in the previous 7 days. View response times",
          to: "#speed",
        },
      ],
    });
  });

  it("prices only the period it read, never at a month's pace, and says what each resource is priced on", async () => {
    const { container } = await openMonitoring(readOf());

    const costs = tableOf(container, "Estimated Cloudflare cost");
    expect({
      estimate: figureOf(container, "Estimated cost").endsWith(
        "List prices (USD), before allowances (partial)"
      ),
      pace: container.textContent.includes("a month"),
      workers: costs.find(([name]) => name === "Workers")?.[1],
    }).toStrictEqual({
      estimate: true,
      pace: false,
      // The costliest first; all three of its parts were read.
      workers: "Requests $0.05 · CPU time $0.02 · Scripts under $0.01",
    });
  });

  it("lists each kind of store with its requests, time awake, rows and what it holds now, the longest awake first", async () => {
    const { container } = await openMonitoring(readOf());

    const kinds = [
      ...([...container.querySelectorAll("main table")]
        .find(
          (table) =>
            table.getAttribute("aria-label") === "Durable Objects by class"
        )
        ?.querySelectorAll("tbody tr") ?? []),
    ].map((row) =>
      [...row.querySelectorAll("th, td")].map((cell) => cell.textContent)
    );

    expect(kinds).toStrictEqual([
      ["Chat session", "400K", "1 h", "100M", "2M", "1.4 GB"],
      ["Clock (core)", "0", "10 min", "0", "0", "Unavailable"],
      ["Clock (connect)", "0", "5 min", "0", "0", "Unavailable"],
    ]);
  });

  it("says a part Cloudflare couldn't give can't be read, in its place, and leaves it out of the estimate, while every other part shows", async () => {
    const { container } = await openMonitoring(readOf());

    const databases = partOf(container, "Databases");
    const cost = partOf(container, "Estimated Cloudflare cost");
    expect({
      unread: databases.includes(
        "Cloudflare did not return these metrics right now. Reload to try again."
      ),
      // Its size was read; its queries and rows weren't, and are never a zero.
      rows: tableOf(container, "Databases"),
      partial: cost.includes(
        "Excluded because Cloudflare did not return metrics right now: Databases rows read, Databases rows written."
      ),
      stores: partOf(container, "Durable Objects").includes("1.4 GB"),
      files: partOf(container, "Files").includes("5.9 GB"),
    }).toStrictEqual({
      unread: true,
      rows: [["Core", "252 MB", "Unavailable", "Unavailable", "Unavailable"]],
      partial: true,
      stores: true,
      files: true,
    });
  });

  it("says a database it has but Cloudflare gave no size for can't be read, and leaves its storage out of the estimate", async () => {
    const { container } = await openMonitoring(
      readOf({
        databaseNames: ["grasp-os-connect", "grasp-os-core"],
        databases: { state: "read", value: [] },
      })
    );

    const cost = partOf(container, "Estimated Cloudflare cost");
    expect({
      rows: tableOf(container, "Databases"),
      estimate: partOf(container, "Databases").includes(" (partial)"),
      resource: tableOf(container, "Estimated Cloudflare cost").some(
        ([name]) => name === "Databases (partial)"
      ),
      missing: cost.includes(
        "Excluded because Cloudflare did not return metrics right now: Databases storage for Connect."
      ),
    }).toStrictEqual({
      rows: [
        ["Connect", "Unavailable", "0", "0", "0"],
        ["Core", "252 MB", "0", "0", "0"],
      ],
      estimate: true,
      resource: true,
      missing: true,
    });
  });

  it("names a kind of store on both Workers apart, and says what it has from what is provisioned, never from a quiet read", async () => {
    const { container } = await openMonitoring(
      readOf({
        storeNames: [],
        databases: { state: "read", value: [] },
        databaseSize: { state: "read", value: [] },
        fileStorage: { state: "read", value: [] },
      })
    );

    const stores = partOf(container, "Durable Objects");
    const databases = partOf(container, "Databases");
    expect({
      clocks: ["Clock (core)", "Clock (connect)"].every((name) =>
        stores.includes(name)
      ),
      chats:
        stores.includes("Chat session") && !stores.includes("Chat session ("),
      // A database it has, quiet this week: listed, its size not read.
      database: databases.includes("Core") && databases.includes("Unavailable"),
      noDatabase: databases.includes("No D1 databases provisioned."),
      noBucket: partOf(container, "Files").includes(
        "No R2 buckets provisioned."
      ),
    }).toStrictEqual({
      clocks: true,
      chats: true,
      database: true,
      noDatabase: false,
      noBucket: true,
    });
  });

  it("reads the period its address names, and says plainly when nothing of it is deployed", async () => {
    const month = await openMonitoring(
      readOf({ period: "month", bucket: "day", buckets: ["2026-12-04"] }),
      "?period=month"
    );
    const asked = month.calls
      .filter(({ fn }) => fn === "fetchMonitoring")
      .map(({ data }) => data);
    const none = await openMonitoring(null);

    expect({
      asked,
      none: none
        .main()
        .includes(
          "This organization has not been deployed yet, so there are no metrics to show."
        ),
    }).toStrictEqual({
      asked: [{ clientId: "acme", period: "month" }],
      none: true,
    });
  });
});

const hourMs = 60 * 60 * 1000;
/** `count` buckets of `stepMs` from `start`, as the read names them. */
const bucketsFrom = (start: string, count: number, stepMs: number) =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(start) + index * stepMs).toISOString()
  );
/** What each named point along the bottom says. */
const named = (read: Parameters<typeof timeTicks>[0]) => {
  const { ticks, format } = timeTicks(read);
  return ticks.map(format);
};

describe("the time along the bottom of Monitoring's charts", () => {
  it("names each day at midnight over 7 days, each round third hour over 24, and each Monday over 30, in UTC", () => {
    const week = named({
      period: "week",
      bucket: "hour",
      buckets: bucketsFrom("2026-11-28T15:00:00Z", 7 * 24, hourMs),
    });
    const day = named({
      period: "day",
      bucket: "hour",
      buckets: bucketsFrom("2026-12-04T15:00:00Z", 24, hourMs),
    });
    const month = named({
      period: "month",
      bucket: "day",
      buckets: bucketsFrom("2026-11-05T00:00:00Z", 30, 24 * hourMs).map((at) =>
        at.slice(0, 10)
      ),
    });

    expect({ week, day, month }).toStrictEqual({
      week: ["Sun 29", "Mon 30", "Tue 1", "Wed 2", "Thu 3", "Fri 4", "Sat 5"],
      day: [
        "15:00",
        "18:00",
        "21:00",
        "00:00",
        "03:00",
        "06:00",
        "09:00",
        "12:00",
      ],
      month: ["Mon 9", "Mon 16", "Mon 23", "Mon 30"],
    });
  });
});
