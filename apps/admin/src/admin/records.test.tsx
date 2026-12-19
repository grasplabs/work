// @vitest-environment happy-dom
import type { AdminSnapshot } from "@grasp-os/shared/admin-snapshot";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { emptyAdminSnapshot } from "../../../deployer/test/snapshots.ts";
import {
  act,
  answeredAdmin,
  gridRow,
  openAdmin,
  settle,
  until,
} from "../../test/app.tsx";

// An organization's records (the Brain's Data, and its Log), as the
// browser shows them from the snapshot its core answers and the trail the
// Worker keeps of it (test/admin-records.test.ts reads that trail).

/** A person on the roster. */
const person = (id: string, name: string, team: string) => ({
  id,
  name,
  email: `${id}@bakkerij.test`,
  team,
  title: "",
  away: false,
});

/** A link that went out on the first day, as it stands now. */
const link = (
  id: string,
  state: AdminSnapshot["links"][number]["state"],
  deletedAt: string | null = null
): AdminSnapshot["links"][number] => ({
  person: id,
  sentAt: "2026-10-05T07:00:00.000Z",
  openedAt: state === "invited" ? null : "2026-10-05T08:00:00.000Z",
  remindedAt: null,
  deletedAt,
  failedMail: null,
  state,
});

/** An interview started on `day`, agreed to that day or stopped halfway. */
const interview = (
  id: string,
  day: string,
  agreed: boolean
): AdminSnapshot["interviews"][number] => ({
  person: id,
  kind: "own",
  startedAt: `${day}T09:00:00.000Z`,
  completedAt: agreed ? `${day}T09:40:00.000Z` : null,
  updatedAt: `${day}T09:40:00.000Z`,
  agreed,
  phase: agreed ? "readback" : "steps",
  stoppedAt: agreed ? null : "steps",
  minutes: 40,
  facts: 8,
  out: 0,
  confirmed: agreed ? 8 : 0,
  shared: 0,
  rating: null,
  feedback: null,
  typed: false,
  interviewer: "stephen",
});

/**
 * A bakery ten days into its interviews: Sales, five people, of whom two
 * agreed to their interview (one on the second day, past the days to ask
 * for a deletion, one on the ninth, still within them), one stopped
 * halfway and one had theirs deleted; Operations, two people, too few to
 * show. Its first conversation was read, both agreements were signed, and
 * two people made their account.
 */
const bakerySnapshot = (name: string): AdminSnapshot => ({
  ...emptyAdminSnapshot(name),
  now: "2026-10-15T10:00:00.000Z",
  roster: {
    teams: [
      { id: "sales", name: "Sales", lead: "lisa", does: "Sells", off: false },
      {
        id: "ops",
        name: "Operations",
        lead: "otto",
        does: "Bakes",
        off: false,
      },
    ],
    people: [
      person("lisa", "Lisa de Vries", "sales"),
      person("tom", "Tom Jansen", "sales"),
      person("ann", "Ann Bos", "sales"),
      person("piet", "Piet Kok", "sales"),
      person("joost", "Joost Bakker", "sales"),
      person("otto", "Otto Smit", "ops"),
      person("mia", "Mia Vos", "ops"),
    ],
  },
  plan: { start: "2026-10-05", days: 14, at: "2026-10-05T07:00:00.000Z" },
  agreements: {
    processing: true,
    assessment: true,
    council: "none",
    processingOn: "2026-09-25",
    assessmentOn: "2026-09-29",
  },
  agreed: true,
  told: true,
  links: [
    link("lisa", "completed"),
    link("tom", "completed"),
    link("ann", "incomplete"),
    link("piet", "invited", "2026-10-12T12:00:00.000Z"),
    link("joost", "invited"),
    link("otto", "opened"),
    link("mia", "invited"),
  ],
  interviews: [
    interview("lisa", "2026-10-06", true),
    interview("tom", "2026-10-13", true),
    interview("ann", "2026-10-14", false),
  ],
  kickoff: { at: "2026-09-24T10:00:00.000Z", known: 0.6 },
  members: [
    {
      userId: "u-eva",
      name: "Eva Mulder",
      email: "eva@bakkerij.test",
      role: "admin",
      joinedAt: "2026-09-22T10:00:00.000Z",
    },
    {
      userId: "u-bram",
      name: "Bram Visser",
      email: "bram@bakkerij.test",
      role: "builder",
      joinedAt: "2026-09-23T10:00:00.000Z",
    },
  ],
});

/** What `html` shows as text: its tags gone, its spaces one each. */
const textOf = (html: string): string =>
  html
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll(/\s+/gu, " ");

/** The text of the part titled `title` of a section, to the next part. */
const panelOf = (html: string, title: string): string => {
  const at = html.indexOf(`>${title}</h2>`);
  const next = html.indexOf("</h2>", at + title.length + 6);
  return at === -1
    ? ""
    : textOf(html.slice(at, next === -1 ? undefined : next));
};

/** The day `at` falls on in UTC, as the log heads it: "15 Oct 2026". */
const headOf = (at: Date): string =>
  `${at.getUTCDate()} ${at.toLocaleString("en", { month: "short", timeZone: "UTC" })} ${at.getUTCFullYear()}`;

describe("an organization's records", () => {
  /** Companies opened in this test, each answering `core.admin`, added at `added`. */
  let made: {
    clientId: string;
    name: string;
    core: { admin: AdminSnapshot };
    added: Date;
  }[] = [];
  beforeEach(() => {
    made = [];
  });
  /** A company Grasp added just now, its core answering an empty snapshot until the test says otherwise. */
  const liveClient = async () => {
    const clientId = `client-${made.length + 1}`;
    const company = {
      clientId,
      name: `Acme ${clientId}`,
      core: { admin: emptyAdminSnapshot("Acme") },
      added: new Date(),
    };
    made.push(company);
    return await Promise.resolve(company);
  };
  /** The page at `path`, its markup as the browser shows it; each company's trail is its being added. */
  const page = async (path: string) => {
    const admins = made.map(({ clientId, name, core }) =>
      answeredAdmin({
        client: gridRow({ id: clientId, name }),
        snapshot: core.admin,
      })
    );
    const ofId = (data: unknown) =>
      made.find(
        ({ clientId }) => JSON.stringify(data) === JSON.stringify({ clientId })
      );
    const opened = await openAdmin(path, {
      fetchClientGrid: admins.map(({ client }) => client),
      fetchClientAdmin: (data: unknown) =>
        admins.find(({ client }) => client.id === ofId(data)?.clientId) ?? null,
      fetchBrainReport: null,
      fetchOrganizationTrail: (data: unknown) => {
        const company = ofId(data);
        return company === undefined
          ? []
          : [{ at: company.added.getTime(), what: "made" }];
      },
    });
    return { html: opened.html() };
  };

  it("says in the Brain's Data what is kept of the interviews, who had theirs deleted, and what the company sees of every team", async () => {
    const bakery = await liveClient();
    bakery.core.admin = bakerySnapshot("Bakkerij");

    const { html } = await page(
      `/organizations/${bakery.clientId}/brain?tab=data`
    );
    const kept = panelOf(html, "What is kept");
    const deleted = panelOf(html, "Deleted because they asked");
    const sees = panelOf(html, "What the company itself sees");

    expect({
      toCome: html.includes("This section isn’t in the admin yet."),
      kept: [
        "The first conversation Read by Stephen",
        "Interviews people agreed to 2",
        "Interviews that stopped halfway 1",
        // Lisa's days to ask are over; Tom's aren't.
        "Can still be deleted, for 7 days after the interview 1",
      ].map((line) => kept.includes(line)),
      deleted: deleted.includes("Piet Kok Sales"),
      nobodyElse: ["Lisa de Vries", "Tom Jansen", "Ann Bos"].some((name) =>
        deleted.includes(name)
      ),
      sees: [
        "Sales 5 people 5 2 1 40%",
        "Operations 2 people 2 0 0 0%",
        // Operations counts in everyone's numbers, small as it is.
        "Everyone 7 people 7 2 1 29%",
      ].map((line) => sees.includes(line)),
    }).toStrictEqual({
      toCome: false,
      kept: [true, true, true, true],
      deleted: true,
      nobodyElse: false,
      sees: [true, true, true],
    });
  });

  it("says in the Brain's Data that nothing is there yet for a company with no roster, no interviews and no first conversation", async () => {
    const empty = await liveClient();
    empty.core.admin = emptyAdminSnapshot("Empty");

    const { html } = await page(
      `/organizations/${empty.clientId}/brain?tab=data`
    );

    expect({
      conversation: panelOf(html, "What is kept").includes(
        "The first conversation Not brought in yet"
      ),
      deleted: panelOf(html, "Deleted because they asked").includes(
        "Nobody asked."
      ),
      sees: panelOf(html, "What the company itself sees").includes(
        "Nothing yet. The teams come with the company’s own sign-in."
      ),
    }).toStrictEqual({ conversation: true, deleted: true, sees: true });
  });

  it("lists in the Log what happened at the company and that Grasp added it here, the newest first, and nothing of another organization", async () => {
    const bakery = await liveClient();
    bakery.core.admin = bakerySnapshot("Bakkerij");
    const other = await liveClient();
    other.core.admin = emptyAdminSnapshot("Other");

    const { html } = await page(`/organizations/${bakery.clientId}/log`);
    const text = textOf(html);
    const added = `${headOf(bakery.added)} ${bakery.added.toISOString().slice(11, 16)} Added this organization. Grasp staff`;
    const lines = [
      added,
      "29 Sep 2026 In place: Risk assessment. Organization",
      "25 Sep 2026 In place: Data processing agreement. Organization",
      "23 Sep 2026 1 person made their account. Organization 1 person was invited into the platform. Organization",
      "22 Sep 2026 1 person made their account. Organization 1 person was invited into the platform. Organization",
    ];
    const at = lines.map((line) => text.indexOf(line));

    expect({
      toCome: html.includes("This section isn’t in the admin yet."),
      // A short log is read as it is: only a long one is charted.
      chart: html.includes(">Activity by actor</h2>"),
      found: at.map((index) => index !== -1),
      newestFirst: at.every(
        (index, order) => order === 0 || index > (at[order - 1] ?? -1)
      ),
      // Each organization's log is its own: the other one was added too.
      added: text.split("Added this organization.").length - 1,
      // The interviews as core counts them: the day the team was told, and who finished.
      history: [
        "The organization notified its team.",
        "finished their interview.",
      ].map((line) => text.includes(line)),
    }).toStrictEqual({
      toCome: false,
      chart: false,
      found: [true, true, true, true, true],
      newestFirst: true,
      added: 1,
      history: [true, true],
    });
  });
});

/**
 * A bakery whose platform a hundred people joined, one a day from 1 June
 * to 8 September, each first invited: a log of 202 entries, counted up to
 * 15 October, with Grasp adding it here on 14 October.
 */
const longLog = (): AdminSnapshot => ({
  ...emptyAdminSnapshot("Bakkerij"),
  now: "2026-10-15T10:00:00.000Z",
  plan: { start: "2026-10-05", days: 14, at: "2026-10-05T07:00:00.000Z" },
  told: true,
  agreed: true,
  members: Array.from({ length: 100 }, (_, index) => ({
    userId: `u-${index}`,
    name: `Member ${index}`,
    email: `m${index}@bakkerij.test`,
    role: "builder" as const,
    joinedAt: new Date(Date.UTC(2026, 5, 1 + index, 9)).toISOString(),
  })),
});

const main = (): Element => document.querySelector("main") ?? document.body;

/** The control of `role` named `name` (its `aria-label`, or else its words). */
const control = (role: string, name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(`[role="${role}"], ${role}`)].find(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name
  );

/** The control of `role` whose name starts with `start`. */
const controlFrom = (role: string, start: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(`[role="${role}"], ${role}`)].find(
    (each) =>
      (
        each.getAttribute("aria-label") ??
        each.textContent?.trim() ??
        ""
      ).startsWith(start)
  );

const press = async (element: HTMLElement | undefined) => {
  await act(() => {
    element?.click();
  });
  await settle();
};

/** Picks `option` of the menu `opener` opens, as a person does. */
const pick = async (
  opener: HTMLElement | undefined,
  role: string,
  option: string
) => {
  await press(opener);
  await until(() => controlFrom(role, option) !== undefined);
  await press(controlFrom(role, option));
};

/** Types `words` into the log's search, as a person does. */
const search = async (words: string) => {
  const input = main().querySelector<HTMLInputElement>(
    'input[aria-label="Search log entries"]'
  );
  await act(() => {
    if (input === null) {
      return;
    }
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, words);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};

/** How many entries the log says it shows, as its count line reads. */
const count = (): string =>
  [...main().querySelectorAll('[aria-live="polite"]')]
    .map((each) => each.textContent ?? "")
    .find((said) => /\bentr(?:y|ies)\b/u.test(said)) ?? "";

/** The days the list heads, in order. */
const days = (): string[] =>
  [...main().querySelectorAll("h3")].map((each) => each.textContent ?? "");

/** How many entries the list shows. */
const rows = (): number =>
  main().querySelectorAll('ol[aria-label="Log entries, newest first"] ol > li')
    .length;

describe("looking something up in an organization's log", () => {
  const bakery = gridRow({ id: "bakkerij", name: "Bakkerij" });

  /** The bakery's Log, its trail its adding on 14 October. */
  const openLog = async (snapshot: AdminSnapshot) =>
    await openAdmin("/organizations/bakkerij/log", {
      fetchClientGrid: [bakery],
      fetchClientAdmin: answeredAdmin({ client: bakery, snapshot }),
      fetchOrganizationTrail: [
        { at: Date.UTC(2026, 9, 14, 8, 30), what: "made" },
      ],
    });

  it("says what the log holds and what it leaves to the Setup's history, and where what it shows is followed up", async () => {
    await openLog(longLog());
    const scope = main().textContent ?? "";
    const history = control("a", "Setup history");
    const followUp = [
      ...main().querySelectorAll<HTMLAnchorElement>(
        'nav[aria-label="Follow up in"] a'
      ),
    ].map((each) => [each.textContent, each.getAttribute("href")]);

    await search("added this");

    expect({
      scope: scope.includes(
        "Shows events reported by this organization's workspace through 15 Oct 2026, plus when Grasp added the organization. Organization events are recorded by date only, and timestamps are in UTC."
      ),
      history: history?.getAttribute("href"),
      followUp,
      // Only what was added here is left: it is followed up in the Setup.
      narrowedFollowUp: [
        ...main().querySelectorAll('nav[aria-label="Follow up in"] a'),
      ].map((each) => each.textContent),
    }).toStrictEqual({
      scope: true,
      history: "/organizations/bakkerij/setup?tab=history",
      followUp: [
        ["Details", "/organizations/bakkerij/details"],
        ["Interviews", "/organizations/bakkerij/interviews"],
        ["Setup", "/organizations/bakkerij/setup"],
      ],
      narrowedFollowUp: ["Setup"],
    });
  });

  it("narrows a long log by words, a stretch of time and who did it, each choice taken away again, in the page alone", async () => {
    const page = await openLog(longLog());
    const callsAtFirst = page.calls.length;
    const atFirst = { count: count(), rows: rows() };

    await search("NOTIFIED ITS TEAM");
    const searched = { count: count(), days: days() };
    await press(control("button", "Clear filters"));
    const everything = count();

    await pick(
      control("button", "Time range: Any time"),
      "menuitemradio",
      "Last 30 days"
    );
    const lastMonth = {
      count: count(),
      // Only from 16 September on: the members joined before it.
      days: days(),
    };

    await pick(
      controlFrom("button", "Filter"),
      "menuitemcheckbox",
      "Grasp staff"
    );
    const byHand = {
      count: count(),
      days: days(),
      chosen: control("button", "Remove Grasp staff") !== undefined,
    };
    await press(control("button", "Remove Grasp staff"));
    const taken = count();

    expect({
      atFirst,
      searched,
      everything,
      lastMonth,
      byHand,
      taken,
      // Nothing of it in the address, and nothing asked of anyone.
      address: page.router.state.location.href,
      asked: page.calls.length - callsAtFirst,
    }).toStrictEqual({
      atFirst: { count: "202 entries", rows: 150 },
      searched: { count: "1 of 202 entries", days: ["5 Oct 2026"] },
      everything: "202 entries",
      lastMonth: {
        count: "2 of 202 entries, since 16 Sep 2026",
        days: ["14 Oct 2026", "5 Oct 2026"],
      },
      byHand: {
        count: "1 of 202 entries, since 16 Sep 2026",
        days: ["14 Oct 2026"],
        chosen: true,
      },
      taken: "2 of 202 entries, since 16 Sep 2026",
      address: "/organizations/bakkerij/log",
      asked: 0,
    });
  });

  it("shows the newest entries of a long log, under their day, and the rest on request", async () => {
    await openLog(longLog());
    const before = {
      rows: rows(),
      said: main().textContent?.includes(
        "Showing the newest 150 of 202 entries."
      ),
      firstDays: days().slice(0, 3),
    };

    await press(control("button", "Show 52 more"));

    expect({
      before,
      after: rows(),
      more: control("button", "Show 52 more") === undefined,
      lastDay: days().at(-1),
    }).toStrictEqual({
      before: {
        rows: 150,
        said: true,
        firstDays: ["14 Oct 2026", "5 Oct 2026", "8 Sep 2026"],
      },
      after: 202,
      more: true,
      lastDay: "1 Jun 2026",
    });
  });
});
