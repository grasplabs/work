import type { AdminSnapshot } from "@grasp-os/shared/admin-snapshot";
// @vitest-environment happy-dom
import type { Told } from "@grasp-os/shared/admin/org-record";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  emptyAdminSnapshot,
  toldSnapshot,
} from "../../../deployer/test/snapshots.ts";
import { act, companies, settle } from "../../test/app.tsx";
import { allowanceUse } from "./words.ts";

// An organization's AI use and hours, as the browser shows them from the
// snapshot its core answers, which the Worker passes through unchanged
// (test/client-admins.test.ts).

/** One model's calls on a day, as core counts them. */
const calls = (tokensIn: number, tokensOut: number, seconds = 0) => ({
  calls: 1,
  tokensIn,
  kept: 0,
  tokensOut,
  seconds,
});

/**
 * A company whose core counted, today: Stephen reading the first
 * conversation with the careful model (2 million tokens read, 200
 * thousand written: €15) and interviewing with the quick one (1 million
 * read, 200 thousand written: €6), his voice (20 minutes: €1.44), and
 * core's own default model, which has no price (500 thousand read, 100
 * thousand written: its tokens count, not its cost). €22.44 in all, with
 * its contract not known.
 */
const usedSnapshot = (includeUnpriced = true): AdminSnapshot => {
  const empty = emptyAdminSnapshot("Acme");
  return {
    ...empty,
    usage: [
      {
        day: empty.now.slice(0, 10),
        use: {
          reading: { "claude-opus-5-5": calls(2_000_000, 200_000) },
          interviews: {
            "claude-sonnet-5-5": calls(1_000_000, 200_000),
            voice: calls(0, 0, 1200),
            ...(includeUnpriced
              ? {
                  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": calls(
                    500_000,
                    100_000
                  ),
                }
              : {}),
          },
        },
      },
    ],
  };
};

/** The month of `iso`, as the page names it: "Oct 2026". */
const monthName = (iso: string): string =>
  new Date(iso).toLocaleString("en", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

/** The month before `iso`'s, as the page names it. */
const monthBeforeName = (iso: string): string => {
  const at = new Date(iso);
  return monthName(
    new Date(
      Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 1, 15)
    ).toISOString()
  );
};

/** What one piece of work's drawing told by `person`: `volume` a week and `takes` minutes, the middle one normal. */
const tellingOf = (
  volume: [number, number],
  takes: [number, number, number]
): Told => ({
  start: true,
  steps: [],
  end: true,
  way: null,
  waits: [],
  differently: [],
  decides: false,
  own: false,
  ai: false,
  volume,
  volumeOf: "me",
  takes,
  wrong: null,
  right: false,
  ask: false,
  next: false,
  example: null,
  term: false,
  out: [],
  stepMinutes: [],
  caseShares: [],
  gave: { quiet: null, busy: null, per: null, takes: [null, null, null] },
});

/** A piece of work as core draws it, of `team`, done by `doers`, with what each of `told` said of it. */
const workOf = (
  id: string,
  team: string,
  doers: string[],
  told: Record<string, Told>
): AdminSnapshot["works"]["works"][number] => ({
  id,
  team,
  name: id,
  item: ["one", "many"],
  doers,
  share: 1,
  from: "lead",
  drawn: {
    at: new Date().toISOString(),
    from: Object.keys(told),
    starts: "",
    steps: [],
    waits: [],
    differently: [],
    decides: "",
    own: "",
    ai: "",
    right: "",
    ask: "",
    next: "",
    term: null,
    differs: null,
    per: "week",
    unit: "minutes",
    told,
    open: [],
    heard: {},
  },
  stale: false,
});

/**
 * Lisa's company, her interview held: in Sales she and Tom send quotes
 * (her 10 to 20 a week at 15 minutes: 3.75 hours each, 7.5 for both)
 * and chase invoices (nobody said how many); in Support, Lisa answers
 * tickets (40 a week at 30 minutes: 20 hours).
 */
const hoursSnapshot = (): AdminSnapshot => {
  const told = toldSnapshot("Acme", { days: 14, daysIn: 2, leadTalked: true });
  return {
    ...told,
    roster:
      told.roster === null
        ? null
        : {
            ...told.roster,
            teams: [
              ...told.roster.teams,
              {
                id: "support",
                name: "Support",
                lead: "lisa",
                does: "",
                off: false,
              },
            ],
          },
    works: {
      ...told.works,
      works: [
        workOf("sending quotes", "sales", ["lisa", "tom"], {
          lisa: tellingOf([10, 20], [10, 15, 30]),
        }),
        workOf("chasing invoices", "sales", ["lisa", "tom"], {}),
        workOf("answering tickets", "support", ["lisa"], {
          lisa: tellingOf([40, 40], [20, 30, 45]),
        }),
      ],
    },
  };
};

const main = (): Element => document.querySelector("main") ?? document.body;

/** The figure labelled `label`, as its words read: label, value, then its change. */
const figure = (label: string): string =>
  [...main().querySelectorAll('[data-slot="stat"]')]
    .map((stat) => stat.textContent)
    .find((words) => words.startsWith(label)) ?? "";
/** The rows of the table named `label`, each its cells' words. */
const table = (label: string): string[][] =>
  [...main().querySelectorAll(`table[aria-label="${label}"] tbody tr`)].map(
    (row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent)
  );
/** The points along the bottom of the chart named `label`, as its table names them. */
const points = (label: string): string[] =>
  [
    ...([...main().querySelectorAll('[data-slot="chart"] table')]
      .find((each) => each.querySelector("caption")?.textContent === label)
      ?.querySelectorAll("tbody tr th") ?? []),
  ].map((head) => head.textContent);
/** Chooses `item` in the choice named `label`, as a person does: the button, then the item. */
const choose = async (label: string, item: string) => {
  await act(() => {
    [...main().querySelectorAll<HTMLElement>("button")]
      .find((button) =>
        (button.getAttribute("aria-label") ?? "").startsWith(`${label}:`)
      )
      ?.click();
  });
  await settle();
  await act(() => {
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find((each) => each.textContent.trim() === item)
      ?.click();
  });
  await settle();
};

describe("an organization's AI use and hours", () => {
  let shown = companies();
  beforeEach(() => {
    shown = companies();
  });
  /** A company answering `snapshot`: its page's path. */
  const liveClient = async (snapshot: AdminSnapshot): Promise<string> =>
    await Promise.resolve(shown.add(snapshot));
  /** The page at `path`, its markup as the browser shows it, and its main part's alone. */
  const page = async (path: string) => {
    const opened = await shown.open(path);
    return {
      opened,
      html: opened.html(),
      main: opened.container.querySelector("main")?.innerHTML ?? "",
    };
  };

  it("shows what core counted: the month against the one before and the contract, everything so far, what it took and each use and model", async () => {
    const snapshot = usedSnapshot();
    const base = await liveClient(snapshot);

    const { html } = await page(`${base}/ai-use`);
    const has = (text: string) => html.includes(text);
    expect(html).toContain(
      "Only organization requests count toward the monthly AI budget."
    );

    expect({
      // What core counted isn't said to be worked out, only what came before it; and it says it is in euros.
      workedOut: has(
        "calculated from interviews, participants, and workflow runs"
      ),
      euros: has(
        "Costs exclude unpriced models. Token counts include them. Earlier usage is inferred from activity."
      ),
      month: figure(monthName(snapshot.now)),
      // Core doesn't send the contract yet: not known, never unsigned.
      contract: figure("Contract allowance"),
      inAll: figure("Total to date"),
      tokens: figure("Tokens"),
      voice: figure("Voice minutes"),
      // By use: reading and interviews cost; what took nothing, like chat, isn't listed.
      byUse: [
        has(">€15<"),
        has(">€7.44<"),
        has(">Chat<"),
        // The unpriced model's tokens are among the interviews'.
        has("1.5M input, 300K output tokens"),
      ],
      toCome: has("This section isn’t in the admin yet."),
    }).toStrictEqual({
      workedOut: false,
      euros: true,
      month: `${monthName(snapshot.now)}€22Excludes unpriced usage`,
      contract:
        "Contract allowanceNot knownContract not recorded in workspace yet",
      inAll: "Total to date€22Excludes unpriced usage",
      tokens: "Tokens4M3.5M input, 500K output",
      voice: "Voice minutes2020 spoken, 0 transcribed",
      byUse: [true, true, false, true],
      toCome: false,
    });
  });

  it("lists each model that took anything, the costliest first, and says a model without a price is not priced rather than free", async () => {
    const base = await liveClient(usedSnapshot());

    await page(`${base}/ai-use`);

    expect(table("AI usage and estimated cost by model")).toStrictEqual([
      ["Claude Opus 5.5", "2M", "200K", "None", "€15", "67%"],
      ["Claude Sonnet 5.5", "1M", "200K", "None", "€6.00", "27%"],
      ["Stephen’s voice", "None", "None", "20", "€1.44", "6%"],
      [
        "Other models (not priced)",
        "500K",
        "100K",
        "None",
        "Not priced",
        "None",
      ],
    ]);
  });

  it("splits what it cost into five parts at most, the four costliest and the rest together, by model or, once pressed, by use", async () => {
    const empty = emptyAdminSnapshot("Acme");
    // Six priced models, each costing less than the one before at Grasp's
    // prices (@grasp-os/shared/admin/admin-usage): €30, €9, €4.63, €3.60,
    // and €0.15 and €0.12 together.
    const base = await liveClient({
      ...empty,
      usage: [
        {
          day: empty.now.slice(0, 10),
          use: {
            reading: { "claude-opus-5-5": calls(4_000_000, 400_000) },
            interviews: {
              "claude-sonnet-5-5": calls(2_000_000, 200_000),
              conversation: calls(0, 0, 3000),
              voice: calls(0, 0, 3000),
              transcription: calls(0, 0, 1200),
            },
            drawing: { "claude-haiku-4-5": calls(100_000, 10_000) },
          },
        },
      ],
    });
    const { opened } = await page(`${base}/ai-use`);
    // The series the bars stand for, as the chart's table names them for a screen reader.
    const series = () =>
      [
        ...opened.container.querySelectorAll(
          '[data-slot="chart"] table thead th'
        ),
      ]
        .slice(1)
        .map((head) => head.textContent);

    const byModel = series();
    await act(() => {
      [...opened.container.querySelectorAll("button")]
        .find((button) => button.textContent === "By use")
        ?.click();
    });
    await settle();

    expect({ byModel, byUse: series() }).toStrictEqual({
      byModel: [
        "Claude Opus 5.5",
        "Claude Sonnet 5.5",
        "Stephen’s live interviews",
        "Stephen’s voice",
        "Other models",
      ],
      byUse: ["Reading", "Interviews", "Workflow mapping"],
    });
  });

  it("compares a month with the one before, and shows one month alone with every day of it up to today on its axis", async () => {
    const snapshot = usedSnapshot(false);
    const [used] = snapshot.usage;
    // Twice the same use: today, and on the second of the month before.
    const now = new Date(snapshot.now);
    const earlier = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 2)
    )
      .toISOString()
      .slice(0, 10);
    const base = await liveClient({
      ...snapshot,
      usage: used === undefined ? [] : [{ ...used, day: earlier }, used],
    });
    const thisMonth = monthName(snapshot.now);
    const today = Number(snapshot.now.slice(8, 10));

    await page(`${base}/ai-use`);
    const overAll = {
      month: figure(thisMonth),
      bars: points("Monthly estimated AI cost").length,
      took: figure("Tokens"),
    };
    await choose("Period", thisMonth);

    expect({
      overAll,
      month: figure(thisMonth),
      days: points(`Daily estimated AI cost in ${thisMonth}`),
      took: figure("Tokens"),
    }).toStrictEqual({
      overAll: {
        month: `${thisMonth}€22Same as ${monthBeforeName(snapshot.now)}`,
        bars: 2,
        took: "Tokens6.8M6M input, 800K output",
      },
      month: `${thisMonth}€22Same as ${monthBeforeName(snapshot.now)}`,
      days: Array.from(
        { length: today },
        (_, index) =>
          `${index + 1} ${new Date(snapshot.now).toLocaleString("en", { month: "short", timeZone: "UTC" })}`
      ),
      // One month's use alone, not everything so far.
      took: "Tokens3.4M3M input, 400K output",
    });
  });

  it("says nothing is used yet where core counted nothing, with the way to the first conversation", async () => {
    const base = await liveClient(emptyAdminSnapshot("Acme"));

    const { html } = await page(`${base}/ai-use`);

    expect({
      nothing: html.includes("No AI usage yet"),
      way: html.includes(`href="${base}/steps"`),
      figures: html.includes("Total to date"),
    }).toStrictEqual({ nothing: true, way: true, figures: false });
  });

  it("shows the use of a model without a price, though it cost nothing", async () => {
    const empty = emptyAdminSnapshot("Acme");
    const base = await liveClient({
      ...empty,
      usage: [
        {
          day: empty.now.slice(0, 10),
          use: {
            interviews: {
              "@cf/meta/llama-3.3-70b-instruct-fp8-fast": calls(
                500_000,
                100_000
              ),
            },
          },
        },
      ],
    });

    const { html } = await page(`${base}/ai-use`);

    expect({
      nothing: html.includes("No AI usage yet"),
      figures: html.includes("Total to date"),
      // Its tokens show with the use they went to, which says it isn't priced.
      byUse: html.includes("500K input, 100K output tokens"),
      notPriced: html.includes(">Not priced<"),
      total: figure("Total to date"),
    }).toStrictEqual({
      nothing: false,
      figures: true,
      byUse: true,
      notPriced: true,
      total: "Total to dateNot pricedExcludes unpriced usage",
    });
  });

  it("knows no hours while core sends no drawn work, saying why and leading to where they will come from", async () => {
    const untold = await liveClient(emptyAdminSnapshot("Acme"));
    const empty = emptyAdminSnapshot("Acme");
    // Told today, with its interviews from today on.
    const told = await liveClient({
      ...empty,
      told: true,
      plan: { start: empty.now.slice(0, 10), days: 14 },
    });

    const before = await page(`${untold}/hours`);
    const during = await page(`${told}/hours`);

    expect({
      none: [before, during].map(({ html }) =>
        html.includes("No time estimates yet")
      ),
      before: before.html.includes(
        "Interviews start once the organization notifies its team."
      ),
      during: during.html.includes(
        "Team leads are interviewed first, and their teams follow the same day."
      ),
      toCome: [before, during].some(({ html }) =>
        html.includes("This section isn’t in the admin yet.")
      ),
      // Before its interviews, its steps; during them, the interviews.
      ways: [
        before.main.includes(`href="${untold}/steps"`),
        during.main.includes(`href="${told}/interviews"`),
      ],
    }).toStrictEqual({
      none: [true, true],
      before: true,
      during: true,
      toCome: false,
      ways: [true, true],
    });
  });

  it("shows the hours in the work people gave numbers for, a piece of work without them as not known, each leading to the workflows, and one team alone once chosen", async () => {
    const base = await liveClient(hoursSnapshot());

    const { main: markup } = await page(`${base}/hours`);
    const all = {
      hours: figure("Hours per week"),
      without: figure("Missing estimates"),
      rows: table("Weekly hours by workflow"),
      // Nothing runs yet: no hours freed are said, never as none.
      freed: figure("Freed per week"),
      leads: markup.includes(`href="${base}/workflows"`),
    };
    await choose("Team", "Sales");

    expect({ all, sales: table("Weekly hours by workflow") }).toStrictEqual({
      all: {
        hours: "Hours per week27.5From 2 of 3 workflows",
        without: "Missing estimates1Frequency or duration unknown",
        rows: [
          [
            "Answering tickets",
            "Support",
            "20",
            "1 of 1 person",
            "Still mapping",
          ],
          ["Sending quotes", "Sales", "7.5", "1 of 2 people", "Still mapping"],
          [
            "Chasing invoices",
            "Sales",
            "Not known",
            "0 of 2 people",
            "Still mapping",
          ],
        ],
        freed: "",
        leads: true,
      },
      sales: [
        ["Sending quotes", "Sales", "7.5", "1 of 2 people", "Still mapping"],
        [
          "Chasing invoices",
          "Sales",
          "Not known",
          "0 of 2 people",
          "Still mapping",
        ],
      ],
    });
  });
});

describe("monthly AI allowance", () => {
  it("only signals an overage when priced requests alone exceed the allowance", () => {
    expect(allowanceUse(100, 100, true)).toStrictEqual({
      over: false,
      value: "Incomplete",
      detail: "Unpriced usage prevents comparison with €100",
    });
    expect(allowanceUse(100.25, 100, true)).toStrictEqual({
      over: true,
      value: "Over allowance",
      detail: "Priced usage alone exceeds €100",
    });
    expect(allowanceUse(100.25, 100, false).detail).toBe("€0.25 over €100");
    expect(allowanceUse(100.001, 100, false).detail).toBe(
      "Less than one cent above €100"
    );
    expect(allowanceUse(75, 100, false).value).toBe("75%");
  });
});
