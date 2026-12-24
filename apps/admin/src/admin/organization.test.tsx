// @vitest-environment happy-dom
import type { AdminSnapshot } from "@grasp-os/shared/admin-snapshot";
import { describe, expect, it } from "vite-plus/test";

import {
  emptyAdminSnapshot,
  readySnapshot,
  toldSnapshot,
} from "../../../deployer/test/snapshots.ts";
import {
  act,
  answeredAdmin,
  answeredSummary,
  FailedError,
  gridRow,
  lineOf,
  openAdmin,
  settle,
  until,
} from "../../test/app.tsx";
import type { Answers } from "../../test/app.tsx";
import type { ClientSummary } from "../clients/summary.ts";
import type { Crm } from "../crm/crm.ts";
import { sectionWords } from "./sections.ts";

// An organization's page: its column of sections, its overview and what
// they say of its plan and agreements, as its core's snapshot reads. The
// snapshot is what core sent, passed through by the Worker
// (test/client-admins.test.ts).

const acme = gridRow({ id: "acme", name: "Acme" });

/** What Acme's Setup reads, for a page that opens it: nothing set up yet. */
const setupAnswers: Answers = {
  fetchClientSetup: null,
  fetchClientHosting: null,
  fetchProvisioningProgress: null,
  fetchClientAiStatus: null,
};

/** Acme's page at `path` (under its own), its core having answered `snapshot`. */
const openAcme = async (path: string, snapshot: AdminSnapshot, crm?: Crm) =>
  await openAdmin(`/organizations/acme${path}`, {
    fetchClientGrid: [acme],
    fetchClientAdmin: answeredAdmin({
      client: acme,
      snapshot,
      ...(crm === undefined ? {} : { crm }),
    }),
    ...setupAnswers,
  });

/** What the organization's level of the sidebar says. */
/** Where the organization stands, over each of its sections, in the page. */
const statusOf = (root: Element): string =>
  root.querySelector("main")?.textContent ?? "";

/** The organization's column of sections. */
const columnOf = (root: Element): Element | null =>
  root.querySelector(`nav[aria-label="${acme.name}"]`);

/** The link of the entry titled `title` in the column. */
const entryOf = (root: Element, title: string): Element | undefined =>
  [...(columnOf(root)?.querySelectorAll("a") ?? [])].find((link) =>
    [...link.querySelectorAll("span")].some(
      (span) => span.textContent === title
    )
  );

/** What a column entry says when things wait for Grasp there: "3 things need Grasp". */
const waitsMark = /\d+ things? needs? Grasp/u;

/** Whether the page says a part of its section isn't read yet (its source note). */
const notYetRead = (text: string): boolean =>
  text.includes("not available from this workspace yet") ||
  text.includes("data unavailable");

/** A live organization's figures on its overview, as text. */
const figuresOf = (root: Element): string =>
  root.querySelector('[aria-label="Organization metrics"]')?.textContent ?? "";

/** The part of the page titled `title`. */
const partOf = (root: Element, title: string): Element | undefined =>
  [...root.querySelectorAll("section")].find(
    (section) => section.querySelector("h2")?.textContent === title
  );

/** Presses the button or menu choice named `label` on the page. */
const press = async (label: string): Promise<void> => {
  const target = [
    ...document.querySelectorAll<HTMLElement>(
      'main button,[role="menuitemradio"]'
    ),
  ].find(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent ?? "").trim() ===
      label
  );
  await act(() => {
    target?.click();
  });
  await settle();
};

describe("an organization's page", () => {
  it("lays out an organization: its column of sections in order, what waits where, and over the page how much is known", async () => {
    const { container } = await openAcme("", readySnapshot("Acme"));
    const titles = [
      "Overview",
      "Organization",
      "Details",
      "Onboarding",
      "Steps",
      "Interviews",
      "Workflows",
      "Platform",
      "Setup",
      "Connectors",
      "AI use",
      "Hours",
      "Records",
      "Brain",
      "Log",
    ];
    const column = columnOf(container)?.textContent ?? "";
    const positions = titles.map((title) => column.indexOf(title));
    const text = container.querySelector("main")?.textContent ?? "";

    expect({
      inOrder:
        positions.every((at) => at >= 0) &&
        positions
          .toSorted((a, b) => a - b)
          .every((at, i) => at === positions[i]),
      onOverview: entryOf(container, "Overview")?.getAttribute("aria-current"),
      title: container.querySelector("main h1")?.textContent,
      // Its standing, over every section.
      standing: text.includes("Waiting to open"),
      waits: ["Steps", "Details", "Interviews"].map((title) =>
        waitsMark.test(
          entryOf(container, title)?.closest("li")?.textContent ?? ""
        )
      ),
      source: text.includes("From the company’s own Grasp."),
      needs: [
        "85% known, meeting the 80% opening threshold. Ready for Grasp to open access.",
        "Contract is still in draft.",
      ].map((need) => text.includes(need)),
    }).toStrictEqual({
      inOrder: true,
      onOverview: "page",
      title: "Acme",
      standing: true,
      waits: [true, true, false],
      source: false,
      needs: [true, false],
    });
  });

  it("shows an organization's sections in the sidebar in place of the admin's list, whatever its id", async () => {
    // An id that is also the name of the sidebar's own list.
    const main = gridRow({ id: "main", name: "Main Street" });
    const { container } = await openAdmin("/organizations/main", {
      fetchClientGrid: [main],
      fetchClientAdmin: answeredAdmin({
        client: main,
        snapshot: readySnapshot("Main Street"),
      }),
      ...setupAnswers,
    });
    const shown = [
      ...container.querySelectorAll(
        '[data-slot="sidebar-level"][data-state="active"]'
      ),
    ];

    expect(
      shown.map(
        (level) =>
          level
            .querySelector('[data-slot="sidebar-content"]')
            ?.getAttribute("aria-label") ?? null
      )
    ).toStrictEqual(["Main Street"]);
  });

  it("says an organization whose interviews closed short is at risk, and how long ago they closed", async () => {
    // Five days of interviews, told ten days ago: over, little known.
    const { container } = await openAcme(
      "",
      toldSnapshot("Closed", { days: 5, daysIn: 10, leadTalked: true })
    );

    expect(statusOf(container)).toMatch(
      /At risk.*The interviews closed 5 days ago/u
    );
  });

  it("says the interviews closed today on the day they do", async () => {
    const { container } = await openAcme(
      "",
      toldSnapshot("Closed", { days: 5, daysIn: 5, leadTalked: true })
    );

    expect(statusOf(container)).toMatch(/The interviews closed today(?! ago)/u);
  });

  it("counts the interviews' day and the risk as core does, so the page and Home agree", async () => {
    // Told ten days ago: core's day 11 of 14, three quarters gone with
    // less known than an even pace towards 80% (63%) gives.
    const told = toldSnapshot("Behind", {
      days: 14,
      daysIn: 10,
      leadTalked: true,
    });
    const { container } = await openAcme("", {
      ...told,
      gate: { ...told.gate, known: 40 },
    });

    expect(statusOf(container)).toMatch(/At risk.*Day 11 of 14/u);
  });

  it("calls an organization live while its gate is open, though Grasp never gave a go", async () => {
    const ready = readySnapshot("Acme");
    const { container } = await openAcme("", {
      ...ready,
      // A deployment that started open: no go recorded, no first
      // conversation brought in.
      gate: { ...ready.gate, open: true, openedAt: null },
      kickoff: null,
    });
    const next =
      container.querySelector('section[aria-labelledby="next"]')?.textContent ??
      "";

    expect({
      live: statusOf(container).includes("LiveOpen, without interviews"),
      onboarding: ["Review launch", "Upload transcript"].some((words) =>
        next.includes(words)
      ),
    }).toStrictEqual({ live: true, onboarding: false });
  });

  it("leads with what its own platform needs, settled on its Setup, before anything its core says", async () => {
    const failing = gridRow({
      id: "acme",
      name: "Acme",
      rollout: {
        failed: { releaseId: "2026.11.20-1", error: null },
        retried: null,
        behind: 0,
        channelStopped: null,
      },
    });
    const { container } = await openAdmin("/organizations/acme", {
      fetchClientGrid: [failing],
      fetchClientAdmin: answeredAdmin({
        client: failing,
        snapshot: readySnapshot("Acme"),
      }),
      ...setupAnswers,
    });
    const next = container.querySelector('section[aria-labelledby="next"]');

    expect({
      deploy: next?.textContent?.includes("Deployment of 2026.11.20-1 failed"),
      action: next?.querySelector('a[href="/organizations/acme/setup"]')
        ?.textContent,
      goAfter: (
        partOf(container, "Other open items")?.textContent ?? ""
      ).includes("Ready for Grasp to open access."),
    }).toStrictEqual({
      deploy: true,
      action: "Open Setup",
      goAfter: true,
    });
  });

  it("leads a paused organization's overview with resuming its interviews, on its steps", async () => {
    const { container } = await openAcme("", {
      ...toldSnapshot("Paused", { days: 14, daysIn: 3, leadTalked: true }),
      paused: true,
    });
    const next = container.querySelector('section[aria-labelledby="next"]');
    const action = next?.querySelector('a[href="/organizations/acme/steps"]');

    expect({
      paused: next?.textContent?.includes("Interviews are paused"),
      waits: next?.textContent?.includes("Waiting on Grasp"),
      action: action?.textContent,
    }).toStrictEqual({
      paused: true,
      waits: true,
      action: "Resume the interviews",
    });
  });

  it("shows a section under its own path, titled, saying only where what isn't read yet will come from", async () => {
    const snapshot = readySnapshot("Acme");
    const details = await openAcme("/details", snapshot);
    const detailsPage = {
      title: details.container.querySelector("main h1")?.textContent,
      // What the section is for, under its title.
      about: details.main().includes(sectionWords.details.about),
      // Not linked in Stripe yet.
      source: details
        .main()
        .includes("Billing and invoices: Stripe data unavailable."),
      current: entryOf(details.container, "Details")?.getAttribute(
        "aria-current"
      ),
      overviewCurrent:
        entryOf(details.container, "Overview")?.getAttribute("aria-current") ??
        null,
    };
    const usage = await openAcme("/ai-use", snapshot);
    const usagePage = [
      usage.container.querySelector("main h1")?.textContent,
      notYetRead(usage.main()),
    ];
    const setup = await openAcme("/setup", snapshot);

    expect({
      details: detailsPage,
      usage: usagePage,
      setup: [
        setup.container.querySelector("main h1")?.textContent,
        notYetRead(setup.main()),
      ],
    }).toStrictEqual({
      details: {
        title: "Details",
        about: true,
        source: true,
        current: "page",
        overviewCurrent: null,
      },
      usage: ["AI use", false],
      setup: ["Setup", false],
    });
  });

  it("says nothing is known of a contract core doesn't hold, with no draft or fee, beside the agreements as core has them", async () => {
    const empty = emptyAdminSnapshot("Acme");
    const { container, main } = await openAcme("/details?tab=contract", {
      ...empty,
      agreements: {
        processing: true,
        assessment: false,
        council: "waiting",
        processingOn: "2026-09-02",
      },
      members: [
        {
          userId: "user-anna",
          name: "Anna",
          email: "anna@acme.test",
          role: "admin",
          joinedAt: "2026-09-03T09:00:00.000Z",
        },
        {
          userId: "user-bram",
          name: "Bram",
          email: "bram@acme.test",
          role: "user",
          joinedAt: "2026-09-04T09:00:00.000Z",
        },
      ],
    });
    const page = main();
    const agreed = partOf(container, "Pre-interview agreements");
    await press("Provider examples by feature");
    expect(agreed?.textContent).toContain(
      "ElevenLabsLive interviews with Stephen and voice synthesis."
    );
    expect(agreed?.textContent).toContain("MistralLive transcription.");
    expect(agreed?.textContent).toContain(
      "OpenAIChat when selected, audio transcription, and opportunity mapping. Grasp may also use OpenAI for chat titles and Home summaries even when another chat model is selected."
    );
    expect(agreed?.textContent).toContain("signed data processing agreement");
    const agreementOf = (name: string): string =>
      [...(agreed?.querySelectorAll("li") ?? [])].find((item) =>
        item.textContent?.includes(name)
      )?.textContent ?? "";

    expect({
      toCome: page.includes("This section isn’t in the admin yet."),
      summary: {
        contract: [
          "Not known yet",
          "Being written",
          "Draft",
          "not sent yet",
          "€0",
        ].some((words) => page.includes(words)),
        runs: page.includes("Still runs"),
        fee: page.includes("Fee a month"),
      },
      parts: ["The terms", "What it gives the company", "Invoices"].map(
        (title) => partOf(container, title) ?? null
      ),
      agreements: {
        open: agreed?.textContent?.includes(
          "All three are required before inviting the team. 2 still open."
        ),
        processing: agreementOf("Data processing agreement").includes(
          "In place since 2 Sep 2026"
        ),
        assessment: agreementOf("Risk assessment").includes("Not signed"),
        council: agreementOf("Works council").includes("Pending"),
        others: agreed?.textContent?.includes("Provider examples by feature"),
      },
    }).toStrictEqual({
      toCome: false,
      summary: { contract: false, runs: false, fee: false },
      parts: [null, null, null],
      agreements: {
        open: true,
        processing: true,
        assessment: true,
        council: true,
        others: true,
      },
    });
  });

  it("says the agreements aren't recorded yet while core holds nothing of them, instead of reading that as no works council", async () => {
    const { container } = await openAcme(
      "/details?tab=contract",
      emptyAdminSnapshot("Acme")
    );
    const part =
      partOf(container, "Pre-interview agreements")?.textContent ?? "";

    expect({
      description: part.includes(
        "No agreements recorded in the workspace yet. All three are required before sending interview invitations."
      ),
      notRecorded: part.split("Not recorded").length - 1,
      noCouncil: part.includes("No works council"),
    }).toStrictEqual({ description: true, notRecorded: 3, noCouncil: false });
  });
});

describe("an organization's overview", () => {
  it("leads with what comes next and who it waits on, then lists what else needs Grasp, each opening where it is settled", async () => {
    const { container, text } = await openAcme("", readySnapshot("Acme"));
    const next =
      container.querySelector('section[aria-labelledby="next"]')?.textContent ??
      "";
    const more = partOf(container, "Other open items");
    const rows = [...(more?.querySelectorAll("a") ?? [])].map((link) => [
      link.textContent ?? "",
      link.getAttribute("href"),
    ]);

    expect({
      next: [
        "Ready for Grasp to open access.",
        "Waiting on Grasp",
        "Review launch",
      ].map((words) => next.includes(words)),
      more: rows.map(([, href]) => href),
      waits:
        (more?.textContent ?? "").split("Waiting on the company").length - 1,
      lines: [
        "Data processing agreement is not signed yet.",
        "Risk assessment is not signed off yet.",
      ].map((line) => (more?.textContent ?? "").includes(line)),
      // A contract core doesn't hold is nothing to settle.
      contract: text().includes("Contract is still in draft."),
    }).toStrictEqual({
      next: [true, true, true],
      more: [
        "/organizations/acme/details?tab=contract",
        "/organizations/acme/details?tab=contract",
      ],
      waits: 2,
      lines: [true, true],
      contract: false,
    });
  });

  it("keeps the next step and account visible while workflow summaries load", async () => {
    const held = Promise.withResolvers<ClientSummary[]>();
    const { container } = await openAdmin(
      "/organizations/acme",
      {
        fetchClientGrid: [acme],
        fetchClientAdmin: answeredAdmin({
          client: acme,
          snapshot: readySnapshot("Acme"),
        }),
        fetchClientSummaries: async () => await held.promise,
        ...setupAnswers,
      },
      { rest: false }
    );
    await until(() => container.querySelector("main #account") !== null);
    expect(container.querySelector("main #lifecycle")).not.toBeNull();
    expect(container.querySelector("main #runs")).toBeNull();
    held.resolve([]);
    await settle();
  });

  it("says how a live company uses Grasp from its summary: people active last week, a few as 1–4, and its runs", async () => {
    const ready = readySnapshot("Acme");
    const openedAt = new Date(Date.parse(ready.now) - 7 * 86_400_000);
    const live = answeredAdmin({
      client: acme,
      snapshot: {
        ...ready,
        gate: { ...ready.gate, open: true, openedAt: openedAt.toISOString() },
      },
    });
    const usedBy = (people: (number | "1–4")[]): ClientSummary => {
      const summary = answeredSummary({ client: acme });
      if (summary.state !== "answered") {
        throw new Error("Expected an answered summary");
      }
      return {
        ...summary,
        summary: {
          ...summary.summary,
          activity: {
            runs: [{ day: ready.now.slice(0, 10), done: 12, failed: 2 }],
            workflowsLive: 3,
            appsLive: 2,
            agentsOn: 1,
            activePeople: people.map((count, at) => ({
              week: `2026-11-${String(2 + 7 * at).padStart(2, "0")}`,
              people: count,
            })),
          },
        },
      };
    };
    const open = async (summary: ClientSummary) =>
      await openAdmin("/organizations/acme", {
        fetchClientGrid: [acme],
        fetchClientAdmin: live,
        fetchClientSummaries: [summary],
        ...setupAnswers,
      });
    const many = await open(usedBy([4, 6, 2]));
    const manyFigures = figuresOf(many.container);
    const few = await open(usedBy([6, "1–4", 2]));

    expect({
      many: [
        "Active people last week6of 0 members, +2 vs prior week",
        "Finished runs (7 days)142 failed",
        "Live workflows31 agent active",
      ].map((words) => manyFigures.includes(words)),
      few: figuresOf(few.container).includes(
        "Active people last week1–4of 0 members"
      ),
      // The chart says a week of a few as such.
      chart: few.main().includes("1 week with 1–4 people."),
      period: few.main().includes("3 weeks including this week"),
    }).toStrictEqual({
      many: [true, true, true],
      few: true,
      chart: true,
      period: true,
    });
  });

  it("says a company turned Grasp staff access off where how it uses Grasp would be", async () => {
    const ready = readySnapshot("Acme");
    const summary = answeredSummary({ client: acme });
    const { container } = await openAdmin("/organizations/acme", {
      fetchClientGrid: [acme],
      fetchClientAdmin: answeredAdmin({
        client: acme,
        snapshot: {
          ...ready,
          gate: { ...ready.gate, open: true, openedAt: ready.now },
        },
      }),
      fetchClientSummaries: [
        summary.state === "answered"
          ? {
              ...summary,
              summary: {
                ...summary.summary,
                staffAccess: "off",
                activity: null,
                asked: null,
              },
            }
          : summary,
      ],
      ...setupAnswers,
    });
    expect(figuresOf(container).match(/Staff access off/gu)?.length).toBe(4);
  });

  it("asks again for what failed on the overview when staff read the page again, and says a missing Grasp AI figure isn't reported", async () => {
    let asked = 0;
    const { container } = await openAdmin("/organizations/acme", {
      fetchClientGrid: [acme],
      fetchClientAdmin: answeredAdmin({
        client: acme,
        snapshot: readySnapshot("Acme"),
      }),
      ...setupAnswers,
      // Its core fails the first time, then answers without a Grasp AI figure.
      fetchClientAiStatus: () => {
        asked += 1;
        if (asked === 1) {
          throw new FailedError();
        }
        return { providers: [] };
      },
    });
    const figure = () =>
      [...container.querySelectorAll("main li")].find((item) =>
        item.textContent?.startsWith("AI budget used (USD)")
      )?.textContent;
    const first = figure();
    const again = [
      ...container.querySelectorAll<HTMLButtonElement>("main button"),
    ].find((button) => button.textContent === "Refresh workspace");
    await act(() => {
      again?.click();
    });
    await settle();

    expect({ first, after: figure() }).toStrictEqual({
      first: "AI budget used (USD)UnavailableWorkspace unreachable",
      after:
        "AI budget used (USD)Not reportedOwn key or budget data unavailable",
    });
  });

  it("lists what staff and the admin did lately, from the admin's own record", async () => {
    const at = new Date();
    const { container } = await openAdmin("/organizations/acme", {
      fetchClientGrid: [acme],
      fetchClientAdmin: answeredAdmin({
        client: acme,
        snapshot: readySnapshot("Acme"),
      }),
      ...setupAnswers,
      fetchClientSetup: {
        history: [
          {
            id: "1",
            at,
            actor: "system",
            action: "deploy.done",
            target: "2026.11.20-1",
            detail: null,
          },
          {
            id: "2",
            at,
            actor: "system",
            action: "provision.progress",
            target: null,
            detail: null,
          },
          {
            id: "3",
            at,
            actor: "staff@grasp.test",
            action: "client.create",
            target: null,
            detail: null,
          },
        ],
      },
    });
    const recent = partOf(container, "Recent activity")?.textContent ?? "";

    expect({
      deploy: recent.includes("Deployment of 2026.11.20-1 is live."),
      byItself: recent.includes("Grasp, by itself"),
      added: recent.includes("Added it.staff@grasp.test"),
      // How far a setting up is goes on its Setup's history alone.
      progress: recent.includes("provision.progress"),
    }).toStrictEqual({
      deploy: true,
      byItself: true,
      added: true,
      progress: false,
    });
  });

  it("shows where it stands, and its account at a glance from the system that has each, each opening its tab of Details", async () => {
    const { container } = await openAdmin("/organizations/acme", {
      fetchClientGrid: [acme],
      fetchClientAdmin: answeredAdmin({
        client: acme,
        snapshot: readySnapshot("Acme"),
        // Linked in Stripe, which didn't answer now; not linked in Attio.
        billing: {
          state: "unread",
          customerId: "cus_Acme1",
          url: "https://dashboard.stripe.com/test/customers/cus_Acme1",
          error: "timeout",
        },
        crm: { state: "not_linked" },
      }),
      ...setupAnswers,
    });
    const account = partOf(container, "Account");
    // A tile's link is its title; the rest of it stands beside, in its row.
    const tiles = [...(account?.querySelectorAll("a") ?? [])].map((link) => ({
      to: link.getAttribute("href"),
      says: link.closest("li")?.textContent ?? "",
    }));
    const tileOf = (title: string) =>
      tiles.find((tile) => tile.says.startsWith(title));
    const more = partOf(container, "Other open items")?.textContent ?? "";

    expect({
      at: (
        container.querySelector('main [aria-current="step"]')?.textContent ?? ""
      ).includes("Waiting to open"),
      tiles: tiles.map((tile) => tile.to),
      contract: tileOf("Contract")?.says.includes(
        "No contract recorded in workspace."
      ),
      // Never "paid" while Stripe can't be read.
      billing: ["Stripe", "Unavailable: Stripe request timed out."].map(
        (words) => tileOf("Billing")?.says.includes(words)
      ),
      paid: tileOf("Billing")?.says.includes("paid"),
      crm: ["Attio", "Not linked to an Attio company."].map((words) =>
        tileOf("CRM")?.says.includes(words)
      ),
      // Each further need says where it is settled.
      where: more.includes("In Details"),
    }).toStrictEqual({
      at: true,
      tiles: [
        "/organizations/acme/details?tab=contract",
        "/organizations/acme/details?tab=contract",
        "/organizations/acme/details?tab=members",
        "/organizations/acme/details",
      ],
      contract: true,
      billing: [true, true],
      paid: false,
      crm: [true, true],
      where: true,
    });
  });

  it("counts the interviews' days to the company's own plan", async () => {
    const { container } = await openAcme(
      "",
      toldSnapshot("Acme", { days: 21, daysIn: 3, leadTalked: true })
    );

    expect(statusOf(container)).toMatch(/Day \d+ of 21/u);
  });
});

describe("an organization's details", () => {
  it("shows the company as core has it, its people counted, and every part core doesn't hold as not known yet", async () => {
    // Its list of people in: three people in two teams.
    const { container, main } = await openAcme(
      "/details",
      {
        ...emptyAdminSnapshot("Noordkade"),
        roster: {
          teams: [
            {
              id: "finance",
              name: "Finance",
              lead: "eva",
              does: "",
              off: false,
            },
            { id: "sales", name: "Sales", lead: null, does: "", off: false },
          ],
          people: [
            ["eva", "Eva Bakker", "finance", "CFO"],
            ["ruben", "Ruben de Vries", "finance", ""],
            ["lotte", "Lotte Jansen", "sales", ""],
          ].map(([id = "", name = "", team = "", title = ""]) => ({
            id,
            name,
            email: `${id}@noordkade.test`,
            team,
            title,
            away: false,
          })),
        },
      },
      // No Attio key in Secrets Store, as the Worker answers then.
      { state: "not_connected", recordId: null }
    );
    const page = main();

    expect({
      title: container.querySelector("main h1")?.textContent,
      toCome: page.includes("This section isn’t in the admin yet."),
      // Core holds no website, so there is nothing to open.
      website: page.includes("in a new tab"),
      // Nobody is known for any part, so each says what it is for.
      contacts: [
        "Executive sponsor and decision-maker.",
        "Manages onboarding and the organization’s workspace.",
        "Receives invoices and billing notices.",
        "Handles personal data and privacy questions.",
      ].map((what) => page.includes(what)),
      writes: container.querySelector('main a[href^="mailto:"]'),
      calls: page.includes("Connect Attio above to show calls."),
      papers: [
        "Legal name",
        "Website",
        "Registration number",
        "VAT number",
        "Address",
      ].map((label) => lineOf(container, label)),
      // People of the company are counted, never named here.
      named: ["Eva Bakker", "Ruben de Vries", "Lotte Jansen"].some((person) =>
        page.includes(person)
      ),
    }).toStrictEqual({
      title: "Details",
      toCome: false,
      website: false,
      contacts: [true, true, true, true],
      writes: null,
      calls: true,
      // Core holds no contract, so the name it stands under there isn't known.
      papers: Array.from({ length: 5 }, () => "Not recorded"),
      named: false,
    });
  });

  it("finds a member by name, email, title or role, says how many of all show, and shows everyone again", async () => {
    const people = [
      ["anna", "Anna Visser", "admin"],
      ["bram", "Bram de Jong", "user"],
      ["carla", "Carla Smit", "user"],
    ] as const;
    const { container, main } = await openAcme("/details?tab=members", {
      ...emptyAdminSnapshot("Acme"),
      members: people.map(([id, name, role], at) => ({
        userId: `user-${id}`,
        name,
        email: `${id}@acme.test`,
        role,
        joinedAt: `2026-09-0${String(at + 1)}T09:00:00.000Z`,
      })),
    });
    /** Whom the list shows, by the address a row writes to. */
    const shown = () => [
      ...new Set(
        [...container.querySelectorAll('main a[href^="mailto:"]')].map((link) =>
          link.getAttribute("href")
        )
      ),
    ];
    const find = async (words: string) => {
      const field = container.querySelector<HTMLInputElement>(
        'main input[type="search"]'
      );
      await act(() => {
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value"
        )?.set?.call(field, words);
        field?.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await settle();
    };
    const all = shown();
    await find("Admin");
    const byRole = { shown: shown(), says: main().includes("Showing 1 of 3.") };
    await find("bram@");
    const byEmail = shown();
    await find("Nobody here");
    const none = main().includes("Nobody matches.");
    await press("Show everyone");
    const again = shown();
    await press("Member status: Everyone (3)");
    const choices = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ].map((item) => [
      item.textContent,
      item.getAttribute("aria-disabled") === "true",
    ]);

    expect({
      all,
      byRole,
      byEmail,
      none,
      again,
      choices,
      readOnly: main().includes(
        "Manage invitations, roles and access in the organization’s workspace."
      ),
    }).toStrictEqual({
      all: [
        "mailto:anna@acme.test",
        "mailto:bram@acme.test",
        "mailto:carla@acme.test",
      ],
      byRole: { shown: ["mailto:anna@acme.test"], says: true },
      byEmail: ["mailto:bram@acme.test"],
      none: true,
      again: [
        "mailto:anna@acme.test",
        "mailto:bram@acme.test",
        "mailto:carla@acme.test",
      ],
      // Before Grasp opens, everyone with an account is ready for it.
      choices: [
        ["Everyone (3)", false],
        ["In Grasp (0)", true],
        ["Ready for when Grasp opens (3)", false],
        ["Invited (0)", true],
        ["Access taken away (0)", true],
      ],
      readOnly: true,
    });
  });
});

describe("an organization's workflows", () => {
  it("says none is named yet before a lead names the team's work", async () => {
    const { container, main } = await openAcme("/workflows", {
      ...emptyAdminSnapshot("Acme"),
      told: true,
    });

    expect({
      title: container.querySelector("main h1")?.textContent,
      none: main().includes(
        "A team’s workflows appear here once its team lead names them."
      ),
      toCome: main().includes("This section isn’t in the admin yet."),
      table: container.querySelector("main table"),
    }).toStrictEqual({
      title: "Workflows",
      none: true,
      toCome: false,
      table: null,
    });
  });
});
