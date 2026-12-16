// @vitest-environment happy-dom
import type { AdminSnapshot } from "@grasp-os/shared/admin-snapshot";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  emptyAdminSnapshot,
  fact,
  interviewingSnapshot,
  linkCode,
  said,
} from "../../../deployer/test/snapshots.ts";
import {
  act,
  answeredAdmin,
  companies,
  gridRow,
  openAdmin,
  settle,
  until,
} from "../../test/app.tsx";
import { formatDate } from "./words.ts";

// An organization's interviews, as the browser shows them from the
// snapshots their cores answer. That the Worker drops what a core must never send is in
// test/admin-interviews.test.ts.

/** What of `texts` a page doesn't say. */
const missingIn = (html: string, texts: string[]) =>
  texts.filter((text) => !html.includes(text));

describe("an organization's interviews", () => {
  /** Companies opened in this test, each answering `core.admin`. */
  let made: { clientId: string; core: { admin: AdminSnapshot } }[] = [];
  beforeEach(() => {
    made = [];
  });
  /** A company, its core answering an empty snapshot until the test says otherwise. */
  const liveClient = async () => {
    const made1 = {
      clientId: `client-${made.length + 1}`,
      core: { admin: emptyAdminSnapshot("Acme") },
    };
    made.push(made1);
    return await Promise.resolve(made1);
  };
  /** The page at `path`, its markup as the browser shows it. */
  const page = async (path: string) => {
    const admins = made.map(({ clientId, core }) =>
      answeredAdmin({
        client: gridRow({ id: clientId, name: `Acme ${clientId}` }),
        snapshot: core.admin,
      })
    );
    const opened = await openAdmin(path, {
      fetchClientGrid: admins.map(({ client }) => client),
      fetchClientAdmins: admins,
      fetchClientAdmin: (data: unknown) =>
        admins.find(
          ({ client }) =>
            JSON.stringify(data) === JSON.stringify({ clientId: client.id })
        ) ?? null,
    });
    return {
      html: opened.html(),
      /** Every button on the page by its name: its `aria-label`, or else its words. */
      buttons: [...opened.container.querySelectorAll("button")].map(
        (button) =>
          button.getAttribute("aria-label") ?? button.textContent?.trim() ?? ""
      ),
    };
  };

  it("shows every team, everyone by name with their interview’s numbers, and how Stephen did, in numbers only", async () => {
    const acme = await liveClient();
    const snapshot = interviewingSnapshot();
    acme.core.admin = snapshot;
    const base = `/organizations/${acme.clientId}/interviews`;
    // The last day a link works: the plan's 14th, counting its first.
    const lastDay = new Date(`${snapshot.plan?.start ?? ""}T12:00:00Z`);
    lastDay.setUTCDate(lastDay.getUTCDate() + 13);

    const teams = await page(base);
    const people = await page(`${base}/people`);
    const interviewers = await page(`${base}/stephen`);
    const setup = await page(`${base}/setup`);
    const pages = [teams, people, interviewers, setup];

    expect({
      // What each tab says that isn't there yet: every line it should show.
      missing: {
        teams: missingIn(teams.html, [
          "Interview overview",
          "Finance",
          "1 of 4 talked",
          "Cumulative completions",
          `Links stay open until ${formatDate(lastDay.toISOString())}.`,
        ]),
        people: missingIn(people.html, [
          "Ana Smit",
          "Team lead",
          "Ben Vos",
          "Stopped halfway",
          "Step by step",
          "Cleo Bakker",
          "Invited",
          "Dan Mol",
          "Talking now",
          // Each interview's minutes and what was agreed to, beside its person.
          "Minutes",
          "Facts agreed",
          ">0 of 2<",
          "interview transcripts stay in the organization’s Grasp.",
          // Everyone still without their one reminder, to mark at once.
          "people can still be sent their one reminder.",
        ]),
        interviewers: missingIn(interviewers.html, [
          "What people thought of it",
          "1 of 1 said how it was",
          "5.0 of 5",
          "1 of 3",
          // How the interviews went, as core totals their reviews.
          "How the interviews went",
          "3 of 5",
          "Went in circles",
          "2 of 5 rated interviews had trouble.",
        ]),
        setup: missingIn(setup.html, [
          "How Stephen is set up here",
          "None named yet: the company’s own Grasp doesn’t say which.",
          "What he knows before he says hello",
        ]),
      },
      // Nothing anyone said, and no link's code, on any tab.
      leaked: pages.flatMap((each) =>
        [said, fact, linkCode].filter((text) => each.html.includes(text))
      ),
      toCome: pages.some((each) =>
        each.html.includes("This section isn’t in the admin yet.")
      ),
      // Everyone still without their one reminder, marked at once by one button.
      remindAll: people.buttons.filter((name) =>
        /^Mark \d+ people reminded$/u.test(name)
      ).length,
    }).toStrictEqual({
      missing: {
        teams: [],
        people: [],
        interviewers: [],
        setup: [],
      },
      leaked: [],
      toCome: false,
      remindAll: 1,
    });
  });

  it("says no interview has been held before the company told its team", async () => {
    const acme = await liveClient();
    acme.core.admin = emptyAdminSnapshot("Acme");
    const base = `/organizations/${acme.clientId}/interviews`;

    const teams = await page(base);
    const interviewers = await page(`${base}/stephen`);

    expect([
      teams.html.includes(
        "Nobody is on the list yet. The company’s admin shares its staff list in their onboarding."
      ),
      interviewers.html.includes(
        "No interviews yet. They start once the company has told its team."
      ),
    ]).toStrictEqual([true, true]);
  });

  it("counts nobody as finished while no interview is agreed to", async () => {
    const acme = await liveClient();
    const snapshot = interviewingSnapshot();
    // Only Ben, who stopped halfway, and Dan, who is talking now, have started.
    acme.core.admin = {
      ...snapshot,
      interviews: snapshot.interviews.filter((interview) => !interview.agreed),
    };

    const { html } = await page(
      `/organizations/${acme.clientId}/interviews/stephen`
    );
    /** The figure labelled `label`: its words, its label first. */
    const figureOf = (label: string) =>
      [
        ...new DOMParser()
          .parseFromString(html, "text/html")
          .querySelectorAll('[data-slot="stat"]'),
      ]
        .map((stat) => stat.textContent ?? "")
        .find((words) => words.startsWith(label)) ?? "";

    // None of the two who started.
    expect(figureOf("Finished")).toContain("0 of 2");
  });

  it("says too few interviews are rated while the company's core sends no totals", async () => {
    const acme = await liveClient();
    // Fewer than five rated: core sends none.
    acme.core.admin = { ...interviewingSnapshot(), reviews: null };

    const { html } = await page(
      `/organizations/${acme.clientId}/interviews/stephen`
    );

    expect({
      tooFew: html.includes(
        "Too few interviews are rated to show yet. The totals show once 5 or more are rated, so none points at one person."
      ),
      totals: html.includes("Went well"),
    }).toStrictEqual({ tooFew: true, totals: false });
  });
});

// Who People shows, and what Teams counts now: the state and team in the
// address, so a need or a figure can link to them, the name searched on
// the page; each state's count over everyone, whatever the list shows.
/** The names in the People list, in its order. */
const names = (): string[] =>
  [
    ...document.querySelectorAll(
      'main table[aria-label="People"] tbody tr th, main table[aria-label="People"] tbody tr td:first-child'
    ),
  ]
    .map((cell) => cell.textContent?.replace("Team lead", "").trim() ?? "")
    .filter((name) => name !== "");

/** The control named `name`: its `aria-label`, or else its words. */
const control = (role: string, name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(`[role="${role}"], ${role}`)].find(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name
  );

const press = async (element: HTMLElement | undefined) => {
  await act(() => {
    element?.click();
  });
  await settle();
};

/** Types `words` into the search, as a person does. */
const search = async (words: string) => {
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search people"]'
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

const main = () => document.querySelector("main")?.textContent ?? "";

describe("an organization's people, narrowed", () => {
  let shown = companies();
  beforeEach(() => {
    shown = companies();
  });

  it("shows who started and didn't finish from the address and from its menu, finds someone by name, and clears back to everyone", async () => {
    const base = shown.add(interviewingSnapshot());
    const page = await shown.open(`${base}/interviews/people?show=started`);
    const fromAddress = {
      names: names(),
      showing: main().includes("Showing 2 of 4 people"),
      menu: control("button", "Show: Started, not finished (2)") !== undefined,
    };

    await press(control("button", "Clear filters"));
    const cleared = {
      names: names(),
      address: { ...page.router.state.location.search },
    };

    await press(control("button", "Show: Everyone (4)"));
    await until(() => control("menuitemradio", "Talked (1)") !== undefined);
    await press(control("menuitemradio", "Talked (1)"));
    const talked = {
      names: names(),
      address: { ...page.router.state.location.search },
    };

    await press(control("button", "Clear filters"));
    await search("cleo");
    const found = names();
    await search("nobody by this name");
    const none = {
      said: main().includes("No matching people"),
      rows: names().length,
    };

    expect({ fromAddress, cleared, talked, found, none }).toStrictEqual({
      fromAddress: {
        names: ["Ben Vos", "Dan Mol"],
        showing: true,
        menu: true,
      },
      cleared: {
        names: ["Ana Smit", "Ben Vos", "Cleo Bakker", "Dan Mol"],
        address: {},
      },
      talked: { names: ["Ana Smit"], address: { show: "talked" } },
      found: ["Cleo Bakker"],
      none: { said: true, rows: 0 },
    });
  });

  it("says nobody matches a state no one is in, with the way back to everyone", async () => {
    const base = shown.add(interviewingSnapshot());
    await shown.open(`${base}/interviews/people?show=failed`);
    const before = {
      said: main().includes("No matching people"),
      rows: names(),
    };

    await press(control("button", "Clear filters"));

    expect({ before, after: names().length }).toStrictEqual({
      before: { said: true, rows: [] },
      after: 4,
    });
  });

  it("counts where the people asked stand now on Teams, over every team", async () => {
    const base = shown.add(interviewingSnapshot());
    await shown.open(`${base}/interviews`);
    /** Each figure's words, by its label. */
    const figures = Object.fromEntries(
      [...document.querySelectorAll('[data-slot="stat"]')].map((stat) => {
        const words = stat.textContent ?? "";
        const label = [
          "Completed",
          "In progress",
          "Not started",
          "Can be reminded",
        ].find((each) => words.startsWith(each));
        return [label ?? words, words.slice(label?.length ?? 0)];
      })
    );

    expect({
      talked: figures.Completed,
      started: figures["In progress"],
      unused: figures["Not started"],
    }).toStrictEqual({
      // Ana talked, of the four asked; Ben stopped halfway and Dan is talking now; Cleo has her link.
      talked: "125% of 4 people",
      started: "2Talking now or stopped halfway",
      unused: "1Link sent, not started",
    });
  });
});
