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
      failed: figureOf(container, "Failed"),
      speed: figureOf(container, "Time to answer"),
      cost: figureOf(container, "Estimated cost").startsWith("Estimated cost$"),
    }).toStrictEqual({
      asked: [{ clientId: "acme", period: "week" }],
      requests: "Requests181Kup from 100K the 7 days before",
      failed: "Failed0.3%up from 0.1% the 7 days before",
      speed: "Time to answer64 msup from 60 ms the 7 days before",
      cost: true,
    });
  });

  it("says a part Cloudflare couldn't give can't be read, in its place, and leaves it out of the estimate, while every other part shows", async () => {
    const { container } = await openMonitoring(readOf());

    const databases = partOf(container, "Databases");
    const cost = partOf(container, "What it costs");
    expect({
      unread: databases.includes(
        "Cloudflare couldn’t give these figures now. Reload to try again."
      ),
      // Its size was read; its queries and rows weren't, and are never a zero.
      rows: tableOf(container, "Databases"),
      partial: cost.includes(
        "Not included, as Cloudflare couldn’t give it now: Databases: Rows read; Databases: Rows written."
      ),
      stores: partOf(container, "Chats, Brain and other stores").includes(
        "1.4 GB"
      ),
      files: partOf(container, "Files").includes("5.9 GB"),
    }).toStrictEqual({
      unread: true,
      rows: [["Core", "252 MB", "Not read", "Not read", "Not read"]],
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

    const cost = partOf(container, "What it costs");
    expect({
      rows: tableOf(container, "Databases"),
      estimate: partOf(container, "Databases").includes(", in part"),
      resource: tableOf(container, "What it costs").some(
        ([name]) => name === "Databases (in part)"
      ),
      missing: cost.includes(
        "Not included, as Cloudflare couldn’t give it now: Databases: Storage of Connect."
      ),
    }).toStrictEqual({
      rows: [
        ["Connect", "Not read", "0", "0", "0"],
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

    const stores = partOf(container, "Chats, Brain and other stores");
    const databases = partOf(container, "Databases");
    expect({
      clocks: ["Clock (core)", "Clock (connect)"].every((name) =>
        stores.includes(name)
      ),
      chats:
        stores.includes("Chat session") && !stores.includes("Chat session ("),
      // A database it has, quiet this week: listed, its size not read.
      database: databases.includes("Core") && databases.includes("Not read"),
      noDatabase: databases.includes("It has no database."),
      noBucket: partOf(container, "Files").includes("It has no bucket."),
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
          "Nothing of it is deployed yet, so there is nothing to measure."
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
