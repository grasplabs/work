// @vitest-environment happy-dom
import { auditActorSchema } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import type {
  AuditFilter,
  AuditPage,
  AuditRecord,
} from "@grasp-os/shared/audit-log";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { auditFilterOf, LogBar, LogRecords } from "./audit-log.tsx";
import { logSearchOf } from "./log-search.ts";
import type { LogSearch } from "./log-search.ts";

// The audit trail as an admin works through it: its events 25 a page, Newer
// and Older, Older reading core's next page with the filter the page read
// with; a press on a row opening its details in a sheet over the trail,
// which keeps its columns, and steps to the next event without closing;
// everything an event recorded in those details; the filters, each set
// one a chip to take away; and Export, which says what it holds before it
// downloads.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A record at `seq`, done by the system, unless `event` says otherwise. */
const record = (seq: number, event: Partial<AuditEvent> = {}): AuditRecord => {
  const full: AuditEvent = {
    id: `event-${seq}`,
    at: "2026-01-05T10:00:00.000Z",
    source: "core",
    actor: { type: "system" },
    action: "test.done",
    provenance: [],
    detail: {},
    ...event,
  };
  return {
    seq,
    receivedAt: "2026-01-05T10:00:01.000Z",
    eventJson: JSON.stringify(full),
    event: full,
    type: "action",
    version: 1,
    prevHash: `h${seq - 1}`,
    hash: `hash-of-${seq}`,
    verified: true,
  };
};

/** Records `from` down to `to`, newest first. */
const records = (from: number, to: number): AuditRecord[] =>
  Array.from({ length: from - to + 1 }, (_, at) => record(from - at));

let root: Root | undefined;

const directory = {
  people: new Map([
    ["user-sanne", "Sanne de Wit"],
    ["user-bram", "Bram Jansen"],
  ]),
  teams: new Map(),
  apps: new Map(),
  agents: new Map([["agent-1", "Pipeline agent"]]),
};

/** The moment the page reads at, fixed, so a recent stretch is known. */
const now = new Date("2026-03-01T12:00:00.000Z");

/** Each filter the page asked core to search with. */
let filters: (AuditFilter | undefined)[] = [];

/**
 * The trail as its page shows it at `address`: the bar, and the events
 * with core's first page `first` and its older pages from `older`. The
 * page reads its filters from the address, so choosing one shows it.
 */
const shown = async (
  first: AuditPage,
  older: (before: number) => AuditPage,
  address = "/settings/audit"
): Promise<{ asked: number[]; search: () => LogSearch }> => {
  const asked: number[] = [];
  const session = {
    audit: {
      search: async (filter?: AuditFilter, before?: number) => {
        await Promise.resolve();
        filters.push(filter);
        if (before !== undefined) {
          asked.push(before);
        }
        return before === undefined ? first : older(before);
      },
    },
  };
  const core = {
    withSession: async <T,>(
      run: (reached: typeof session) => Promise<T>
    ): Promise<T> => await run(session),
  };
  const rootRoute = createRootRoute();
  const trail = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/audit",
    validateSearch: (search: Record<string, unknown>) => logSearchOf(search),
    component: () => {
      const search = trail.useSearch();
      const filter = auditFilterOf(search, now);
      return (
        <>
          <LogBar
            directory={directory}
            filter={filter}
            key={JSON.stringify(search)}
            search={search}
          />
          <LogRecords
            directory={directory}
            filter={filter}
            first={first}
            search={search}
          />
        </>
      );
    },
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([trail]),
    history: createMemoryHistory({ initialEntries: [address] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  return {
    asked,
    search: () => logSearchOf(router.state.location.search),
  };
};

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) =>
      each.textContent?.trim() === name ||
      each.getAttribute("aria-label") === name
  );
  if (found === undefined) {
    throw new TypeError(`No button ${name}`);
  }
  return found;
};

const pressElement = async (element: HTMLElement | undefined | null) => {
  if (element === undefined || element === null) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

const press = async (name: string): Promise<void> => {
  await pressElement(button(name));
};

/** Presses the row that says `text`, anywhere on it: its press area. */
const pressRow = async (text: string): Promise<void> => {
  const row = [...document.querySelectorAll("tbody tr")].find((each) =>
    each.textContent?.includes(text)
  );
  await pressElement(row?.querySelector<HTMLElement>("[data-row-target]"));
};

/** Chooses `option` in the select named `name`, as a person does. */
const choose = async (name: string, option: string): Promise<void> => {
  const control = document.querySelector<HTMLElement>(`[aria-label="${name}"]`);
  await pressElement(control);
  const list = document.querySelector(
    `[id="${control?.getAttribute("aria-controls") ?? ""}"]`
  );
  await pressElement(
    [
      ...(list ?? document).querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((each) => each.textContent?.trim().startsWith(option))
  );
};

/** The page of events shown: the range it says, and how many rows. */
const page = () => ({
  range: document.querySelector('nav[aria-label="Pages of events"] p')
    ?.textContent,
  rows: document.querySelectorAll("tbody tr").length,
});

/** The sheet of an event's details, open over the trail. */
const sheet = (): HTMLElement | null =>
  document.querySelector('[role="dialog"][aria-label="Event details"]');

/** What the event's details say, each fact's label run into its value. */
const panel = (): string => sheet()?.textContent ?? "";

/** The chips of the filters set. */
/** The column headers of the trail, in order. */
const headers = () =>
  [...document.querySelectorAll("thead th")].map((each) =>
    each.textContent?.trim()
  );

/** A page with no events. */
const none = () => ({ records: [], next: null });

const chips = (): string[] =>
  [...document.querySelectorAll('[data-slot="badge"]')]
    .map((each) => each.textContent?.trim() ?? "")
    .filter((text) => text !== "");

describe(LogRecords, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
    filters = [];
  });

  it("reads core's older pages with the filter the page read with, a recent stretch's ends included", async () => {
    await shown(
      { records: records(100, 91), next: 91 },
      () => ({ records: records(90, 81), next: null }),
      "/settings/audit?by=staff&since=24h"
    );
    await press("Older");

    expect(filters).toStrictEqual([
      {
        type: undefined,
        action: undefined,
        actorId: undefined,
        actorType: "staff",
        targetId: undefined,
        from: "2026-02-28T12:00:00.000Z",
        to: "2026-03-01T12:00:00.000Z",
      },
    ]);
  });

  it("shows 25 events a page, reading core's next page only once Older needs it", async () => {
    const { asked } = await shown(
      { records: records(40, 1), next: null },
      () => ({ records: [], next: null })
    );
    const first = page();
    await press("Older");
    const second = page();
    const olderAtEnd = button("Older").disabled;
    await press("Newer");

    expect({ first, second, olderAtEnd, back: page(), asked }).toStrictEqual({
      first: { range: "1–25", rows: 25 },
      second: { range: "26–40", rows: 15 },
      olderAtEnd: true,
      back: { range: "1–25", rows: 25 },
      asked: [],
    });
  });

  it("reads on in core until there is a page past this one, filling this one meanwhile", async () => {
    const { asked } = await shown(
      { records: records(100, 91), next: 91 },
      (before) =>
        before === 91
          ? { records: records(90, 81), next: 81 }
          : { records: records(80, 71), next: null }
    );
    await press("Older");

    expect({ asked, page: page() }).toStrictEqual({
      asked: [91, 81],
      page: { range: "26–30", rows: 5 },
    });
  });

  it("offers Older when the latest stretch has no match, and reads on in core to the older ones that do", async () => {
    const { asked } = await shown({ records: [], next: 91 }, (before) =>
      before === 91
        ? { records: [], next: 51 }
        : { records: records(50, 41), next: null }
    );
    const said = document.body.textContent.includes(
      "No events match in the latest stretch of the log."
    );
    await press("Older");

    expect({ said, asked, page: page() }).toStrictEqual({
      said: true,
      asked: [91, 51],
      page: { range: "1–10", rows: 10 },
    });
  });

  it("says why Older stopped when core refuses it before any match was read", async () => {
    await shown({ records: [], next: 91 }, () => {
      throw new Error("Core refused the read.");
    });
    await press("Older");

    expect({
      said: document.body.textContent.includes("Core refused the read."),
      offered: button("Older").disabled,
    }).toStrictEqual({ said: true, offered: false });
  });

  it("opens an event's details from a press on its row, in a sheet over the trail that leaves every column in place", async () => {
    await shown(
      {
        records: [
          record(3, { action: "connector.tools.changed" }),
          record(2, { action: "ai_provider.source_set" }),
          record(1),
        ],
        next: null,
      },
      () => ({ records: [], next: null })
    );
    const before = headers();
    await pressRow("A connector's server changed its tools");

    expect({
      open: sheet() !== null,
      title: panel().includes("A connector's server changed its tools"),
      // No column gives way to the details: they stand over the trail.
      columns: headers(),
      same: headers().join(",") === before.join(","),
    }).toStrictEqual({
      open: true,
      title: true,
      columns: ["When", "Event", "By", "Type"],
      same: true,
    });
  });

  it("steps to the older and the newer event without closing the details", async () => {
    await shown(
      {
        records: [
          record(3, { action: "member.invited" }),
          record(2, { action: "member.removed" }),
          record(1, { action: "member.role.updated" }),
        ],
        next: null,
      },
      () => ({ records: [], next: null })
    );
    await pressRow("Removed a member");
    const first = panel().includes("Removed a member");
    await press("Older event");
    const older = panel().includes("Changed a member's role");
    const oldest = button("Older event").disabled;
    await press("Newer event");
    await press("Newer event");

    expect({
      first,
      older,
      oldest,
      newest: panel().includes("Invited someone"),
      newestEnd: button("Newer event").disabled,
      open: sheet() !== null,
    }).toStrictEqual({
      first: true,
      older: true,
      oldest: true,
      newest: true,
      newestEnd: true,
      open: true,
    });
  });

  it("identifies teammate acts separately from their owners and marks verified deletions", async () => {
    const teammateId = "tm_00000000-0000-4000-8000-000000000001";
    const actor = auditActorSchema.parse({
      type: "teammate",
      teammateId,
      ownerId: "user-sanne",
      generation: 3,
    });
    await shown(
      {
        records: [
          record(3, {
            action: "teammate.erased",
            target: { type: "teammate", id: teammateId },
          }),
          record(2, { actor, action: "connection.call" }),
          record(1, {
            actor: auditActorSchema.parse({
              ...actor,
              teammateId: "tm_00000000-0000-4000-8000-000000000002",
            }),
          }),
        ],
        next: null,
      },
      none
    );
    expect(document.body.textContent).toContain("Deleted teammate");
    await pressRow("Used a connected tool");
    const details = panel();
    expect(
      [
        "ActorDeleted teammate",
        `Actor ID${teammateId}`,
        "Owner IDuser-sanne",
        "Generation3",
      ].filter((word) => !details.includes(word))
    ).toStrictEqual([]);
    await press("Older event");
    expect(panel()).toContain("ActorTeammate");
    expect(auditFilterOf(logSearchOf({ by: "teammate" }), now)).toMatchObject({
      actorType: "teammate",
    });
  });

  it("shows everything an event recorded: when in UTC, who for whom, what about, each detail, and its place in the chain", async () => {
    await shown(
      {
        records: [
          record(7, {
            id: "0b5ad9c4-7f0e-4c1e-9a43-1c2d3e4f5a6b",
            at: "2026-01-05T09:59:58.123Z",
            source: "connect",
            action: "connection.call",
            actor: {
              type: "agent",
              agentId: "agent-1",
              onBehalfOf: "user-sanne",
            },
            target: { type: "connection", id: "connection-42" },
            requestId: "request-abc-123",
            provenance: ["document-9"],
            detail: { outcome: "ok", sideEffect: true, recordsRead: 3 },
          }),
        ],
        next: null,
      },
      () => ({ records: [], next: null })
    );
    await pressRow("Used a connected tool");
    const said = panel();

    expect({
      utc: said.includes("When, in UTC2026-01-05T09:59:58.123Z"),
      logged: said.includes("Logged, in UTC2026-01-05T10:00:01.000Z"),
      type: said.includes("TypeAction"),
      action: said.includes("Actionconnection.call"),
      outcome: said.includes("Outcomeok"),
      source: said.includes("Recorded byConnections service"),
      eventId: said.includes("Event ID0b5ad9c4-7f0e-4c1e-9a43-1c2d3e4f5a6b"),
      request: said.includes("Request IDrequest-abc-123"),
      actor: said.includes("ActorPipeline agent for Sanne de Wit"),
      kind: said.includes("KindAgent"),
      forWhom: said.includes("On behalf ofSanne de Wit"),
      target: said.includes("IDconnection-42"),
      sideEffect: said.includes("Side effectYes"),
      recordsRead: said.includes("Records read3"),
      readFrom: said.includes("Read fromdocument-9"),
      position: said.includes("Position7"),
      verified: said.includes("Yes: it is unchanged"),
      hash: said.includes("Hashhash-of-7"),
      previous: said.includes("Previous hashh6"),
    }).toStrictEqual({
      utc: true,
      logged: true,
      type: true,
      action: true,
      outcome: true,
      source: true,
      eventId: true,
      request: true,
      actor: true,
      kind: true,
      forWhom: true,
      target: true,
      sideEffect: true,
      recordsRead: true,
      readFrom: true,
      position: true,
      verified: true,
      hash: true,
      previous: true,
    });
  });

  it("copies an event's record as the JSON export holds it, its event as the bytes that were hashed", async () => {
    const stored = record(5, { action: "member.invited" });
    // Stored bytes a parse and a write again would change: spacing.
    const hashed = {
      ...stored,
      eventJson: `${stored.eventJson.slice(0, -1)} }`,
    };
    await shown({ records: [hashed], next: null }, none);
    const copied: string[] = [];
    const clipboard = {
      writeText: async (text: string) => {
        await Promise.resolve();
        copied.push(text);
      },
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
    await pressRow("Invited someone");
    await press("Copy the record as the JSON export holds it");

    const { event: _parsed, ...exported } = hashed;
    expect(copied).toStrictEqual([JSON.stringify(exported)]);
  });
});

describe(LogBar, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
    filters = [];
  });

  it("applies a filter as soon as it's chosen, and shows it as a chip", async () => {
    const { search } = await shown(none(), none);
    await choose("When", "Last 7 days");
    await choose("Type", "Configuration");
    await choose("Done by", "Grasp staff");

    expect({ search: search(), chips: chips() }).toStrictEqual({
      search: {
        type: "config",
        action: undefined,
        actor: undefined,
        by: "staff",
        target: undefined,
        since: "7d",
        from: undefined,
        to: undefined,
        archive: undefined,
      },
      chips: ["Last 7 days", "Type: Configuration", "Done by: Grasp staff"],
    });
  });

  it("shows the calendar for a custom range chosen after a recent stretch, which stays until dates are chosen", async () => {
    const { search } = await shown(none(), none, "/settings/audit?since=7d");
    const before = document.querySelector('[data-slot="date-picker"]');
    await choose("When", "Custom range");

    expect({
      before,
      calendar: document.querySelector('[data-slot="date-picker"]') !== null,
      since: search().since,
    }).toStrictEqual({ before: null, calendar: true, since: "7d" });
  });

  it("says an event choice that finds several kinds of event finds every event under it, in its chip and its export", async () => {
    await shown(none(), none, "/settings/audit?action=connection");
    const chip = chips();
    await press("Export");
    const scope = document.querySelector('[role="dialog"]')?.textContent ?? "";

    expect({
      chip,
      export: scope.includes("Events: every connection event"),
    }).toStrictEqual({
      chip: ["Events: every connection event"],
      export: true,
    });
  });

  it("takes one filter away with its chip, and every one with Clear all", async () => {
    const { search } = await shown(
      none(),
      none,
      "/settings/audit?since=30d&type=permission&action=permission.granted&target=request-7&actor=user-bram"
    );
    const before = chips();
    await press("Remove Type: Permission");
    const afterOne = search();
    await press("Clear all");

    expect({ before, afterOne, chips: chips(), all: search() }).toStrictEqual({
      before: [
        "Person or ID: Bram Jansen",
        "Last 30 days",
        "Type: Permission",
        "Event: Granted a permission",
        "About: request-7",
      ],
      afterOne: {
        type: undefined,
        action: "permission.granted",
        actor: "user-bram",
        by: undefined,
        target: "request-7",
        since: "30d",
        from: undefined,
        to: undefined,
        archive: undefined,
      },
      chips: [],
      all: logSearchOf({}),
    });
  });

  it("says what an export will hold before it downloads it with the page's filter, as CSV or JSON, and what a JSON file holds whatever the filters", async () => {
    await shown(none(), none, "/settings/audit?type=config&since=24h");
    const opened: string[] = [];
    const assign = vi
      .spyOn(window.location, "assign")
      .mockImplementation((url: string | URL) => {
        opened.push(String(url));
      });
    let scope = "";
    let json = "";
    try {
      await press("Export");
      scope =
        document.querySelector('[role="dialog"]')?.textContent?.trim() ?? "";
      await press("Download");
      await press("Export");
      await pressElement(
        document.querySelector<HTMLElement>('[role="radio"][value="json"]') ??
          document.querySelectorAll<HTMLElement>('[role="radio"]')[1]
      );
      json =
        document.querySelector('[role="dialog"]')?.textContent?.trim() ?? "";
      await press("Download");
    } finally {
      assign.mockRestore();
    }

    expect({
      holds:
        scope.includes("Type: Configuration") &&
        scope.includes("Last 24 hours"),
      limit: scope.includes("Holds up to 100,000 events."),
      // CSV holds only what the filters match; JSON says what it holds besides.
      csvBeyond: scope.includes("Whatever the filters"),
      jsonBeyond: json.includes(
        "Whatever the filters, a JSON file also lists everyone's calls whose outcome is unknown as it ends"
      ),
      opened,
    }).toStrictEqual({
      holds: true,
      limit: true,
      csvBeyond: false,
      jsonBeyond: true,
      // The stretch the page shows: both its ends, fixed as the page read.
      opened: [
        "/api/audit/export?format=csv&type=config&from=2026-02-28T12%3A00%3A00.000Z&to=2026-03-01T12%3A00%3A00.000Z",
        "/api/audit/export?format=json&type=config&from=2026-02-28T12%3A00%3A00.000Z&to=2026-03-01T12%3A00%3A00.000Z",
      ],
    });
  });
});

/** Who core is asked for, with `by` in the address: the actor's type, and the target's. */
const askedBy = (by: string) => {
  const { actorType, targetType } = auditFilterOf(logSearchOf({ by }));
  return [actorType, targetType];
};

describe(auditFilterOf, () => {
  it("finds workflow runs as core records them, Grasp itself on a run", () => {
    expect([askedBy("run"), askedBy("system")]).toStrictEqual([
      ["system", "workflow_run"],
      ["system", undefined],
    ]);
  });

  it("asks core for a recent stretch back from the moment the page reads and up to it, and a range of days to the end of its last", () => {
    const at = new Date("2026-03-01T12:00:00.000Z");
    const recent = auditFilterOf(
      logSearchOf({ since: "90d", by: "agent" }),
      at
    );
    const days = auditFilterOf(
      logSearchOf({ from: "2026-02-01", to: "2026-02-03" }),
      at
    );

    expect({
      // Both ends fixed as the page reads: the stretch it shows, not one
      // that has grown by the time it's exported.
      recent: [recent.from, recent.to, recent.actorType],
      // A day runs from the viewer's midnight to the next.
      days:
        days.from !== undefined &&
        days.to !== undefined &&
        new Date(days.to).getTime() - new Date(days.from).getTime() >=
          3 * 23 * 3_600_000,
      // A recent stretch is the dates: a range beside it in the address is none.
      both: logSearchOf({ since: "7d", from: "2026-02-01", to: "2026-02-03" }),
    }).toStrictEqual({
      recent: ["2025-12-01T12:00:00.000Z", "2026-03-01T12:00:00.000Z", "agent"],
      days: true,
      both: {
        type: undefined,
        action: undefined,
        actor: undefined,
        by: undefined,
        target: undefined,
        since: "7d",
        from: undefined,
        to: undefined,
        archive: undefined,
      },
    });
  });
});
