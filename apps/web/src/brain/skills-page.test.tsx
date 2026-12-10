// @vitest-environment happy-dom
import type { Opportunity } from "@grasp-os/shared/opportunities";
import type {
  DecidedTeamSkill,
  ListedSkill,
  ListedTeamSkill,
  OwnSkillShare,
  SkillAudienceAsked,
  SkillProposal,
  SkillShareRequest,
  SkillsOverview,
  SkillTeam,
} from "@grasp-os/shared/skills";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { SkillsPage } from "./skills-page.tsx";

// The skills page, against core's `skills` as the page reaches it over
// RPC, faked: a spotlight of cards over All, each a miniature of its
// skill's own instructions, never its YAML, for what waits for the person
// first and then the skills in use; under it the tabs' rows, two to a line,
// the first six and a line that shows the rest; a card or a row opens its
// skill in a dialog, read as a document, with what the person may do:
// their own skill to edit and share from its "…", to try in the chat and to
// delete; a proposal to add or dismiss; a share to approve or decline and a
// shared skill to retire, for an admin. New skill and Edit write a skill
// as fields; and from an opportunity an admin drafts as a skill, the
// composer opens with it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every pending call settle. */
const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 12; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      await Promise.resolve();
    }
  });
};

const own: ListedSkill = {
  name: "quote-a-tender",
  version: 2,
  description: "Quote a tender",
};

const other: ListedSkill = {
  name: "plan-a-trip",
  version: 1,
  description: "Plan a trip",
};

/** Each own skill's `SKILL.md`, as core reads it. */
const ownTexts: Record<string, string> = {
  "quote-a-tender": [
    "---",
    "name: quote-a-tender",
    "description: When a tender comes in",
    "requires:",
    "  connections: [microsoft]",
    "---",
    "",
    "# Quoting a tender",
    "",
    "- Ask for the **deadline**",
    "- Check the margin",
    "",
  ].join("\n"),
  "plan-a-trip":
    "---\nname: plan-a-trip\ndescription: Plan it\n---\nBook the train first.\n",
};

const asked = "---\nname: close-the-month\ndescription: Close it\n---\nSteps.";

const request: SkillShareRequest = {
  id: "share-1",
  name: "close-the-month",
  audience: { kind: "company" },
  status: "pending",
  requestedAt: "2026-11-12T09:00:00.000Z",
  requestedBy: { userId: "u-2", name: "Anna" },
  decidedAt: null,
  version: null,
  superseded: false,
  text: asked,
  replaces: "grasp",
};

/** The company, as a share is for it. */
const forCompany: OwnSkillShare["audience"] = { kind: "company" };

const shareOf = (
  name: string,
  audience: OwnSkillShare["audience"] = forCompany
): OwnSkillShare => ({
  id: `share-of-${name}-${audience.kind}`,
  name,
  audience,
  status: "pending",
  requestedAt: "2026-11-12T09:00:00.000Z",
  requestedBy: { userId: "u-1", name: "Me" },
  decidedAt: null,
  version: null,
  superseded: false,
  outdated: false,
  inUse: false,
});

/** A skill proposed to the person from 2 runs of `send-report`. */
const proposalOf = (key: string, name: string): SkillProposal => ({
  key,
  name,
  description: `When you ask for ${name}`,
  text: `---\nname: ${name}\ndescription: When you ask for ${name}\n---\nAsk which week.\n`,
  basis: {
    workflow: { id: "wf-1", name: "send-report" },
    version: 3,
    runs: [
      { id: "run-5", endedAt: new Date("2026-11-16T09:00:00.000Z") },
      { id: "run-4", endedAt: new Date("2026-11-15T09:00:00.000Z") },
    ],
  },
});

const sales: SkillTeam = { id: "t-1", name: "Sales" };

/** Shows the page on a faked core, as an admin or not. */
const shown = async ({
  admin,
  refusal,
  existing = [],
  waiting = request,
  approveRefusal,
  company = ["file-expenses"],
  overviewRefusals = [],
  teams = [],
  team = [],
  teamSkills = [],
  from,
  proposed = [],
  more = [],
}: {
  admin: boolean;
  /** The person's own skills besides the two every test has. */
  more?: ListedSkill[];
  /** The opportunity the composer starts with, as an admin drafts it. */
  from?: Opportunity;
  /** Refuses saving with this. */
  refusal?: string;
  /** The person's shares already there. */
  existing?: OwnSkillShare[];
  /** The share that waits for an admin. */
  waiting?: SkillShareRequest;
  /** Refuses approving with this, after core moved the share on. */
  approveRefusal?: string;
  /** The names of the company's live skills. */
  company?: string[];
  /** Which reads of the page core refuses, counting from 1. */
  overviewRefusals?: number[];
  /** The teams the person is in. */
  teams?: SkillTeam[];
  /** Their teams' skills. */
  team?: ListedTeamSkill[];
  /** Every team's skill in use, as an admin is shown them. */
  teamSkills?: DecidedTeamSkill[];
  /** The skills proposed to the person. */
  proposed?: SkillProposal[];
}) => {
  const calls: string[] = [];
  const saved: string[] = [];
  const tried: string[] = [];
  const owned = [own, other, ...more];
  const shares: OwnSkillShare[] = [...existing];
  let requests = [waiting];
  let proposals = [...proposed];
  let overviews = 0;
  const skills = {
    proposals: async (): Promise<SkillProposal[]> => {
      await Promise.resolve();
      return [...proposals];
    },
    acceptProposal: async (key: string) => {
      await Promise.resolve();
      calls.push(`accept ${key}`);
      const accepted = proposals.find((each) => each.key === key);
      proposals = proposals.filter((each) => each.key !== key);
      const skill = {
        name: accepted?.name ?? "",
        version: 1,
        description: accepted?.description ?? "",
      };
      owned.push(skill);
      ownTexts[skill.name] = accepted?.text ?? "";
      return skill;
    },
    dismissProposal: async (key: string) => {
      await Promise.resolve();
      calls.push(`dismiss ${key}`);
      proposals = proposals.filter((each) => each.key !== key);
    },
    overview: async (): Promise<SkillsOverview> => {
      await Promise.resolve();
      calls.push("overview");
      overviews += 1;
      if (overviewRefusals.includes(overviews)) {
        throw new Error("Out of reach.");
      }
      return {
        own: [...owned],
        company: company.map((name) => ({
          name,
          description: "File",
          version: 1,
          onItsWay: null,
        })),
        team,
        teams,
        shares: [...shares],
        requests: admin ? requests : null,
        teamSkills: admin ? teamSkills : null,
      };
    },
    save: async (text: string) => {
      await Promise.resolve();
      calls.push(`save ${text.split("\n")[1]}`);
      saved.push(text);
      if (refusal !== undefined) {
        throw new Error(refusal);
      }
      return own;
    },
    share: async (
      name: string,
      version: number,
      audience: SkillAudienceAsked
    ) => {
      await Promise.resolve();
      if (audience === "company") {
        calls.push(`share ${name}@${version}`);
        const share = shareOf(name);
        shares.unshift(share);
        return share;
      }
      calls.push(`share ${name}@${version} with ${audience.team}`);
      const share = shareOf(name, {
        kind: "team",
        team: {
          id: audience.team,
          name: teams.find(({ id }) => id === audience.team)?.name ?? null,
        },
      });
      shares.unshift(share);
      return share;
    },
    retire: async (name: string, audience: SkillAudienceAsked) => {
      await Promise.resolve();
      calls.push(
        audience === "company"
          ? `retire ${name}`
          : `retire ${name} for ${audience.team}`
      );
    },
    approve: async (id: string) => {
      await Promise.resolve();
      calls.push(`approve ${id}`);
      requests = [];
      if (approveRefusal !== undefined) {
        throw new Error(approveRefusal);
      }
      return { ...request, status: "approved" as const, version: 1 };
    },
    remove: async (name: string) => {
      await Promise.resolve();
      calls.push(`remove ${name}`);
      owned.splice(
        owned.findIndex((skill) => skill.name === name),
        1
      );
    },
    read: async (scope: string, name: string) => {
      await Promise.resolve();
      calls.push(`read ${scope} ${name}`);
      return {
        name,
        version: 1,
        text:
          scope === "own"
            ? (ownTexts[name] ?? "")
            : `---\nname: ${name}\ndescription: File\n---\n## Filing\n\nFile every receipt.\n`,
      };
    },
    decline: async (id: string) => {
      await Promise.resolve();
      calls.push(`decline ${id}`);
      requests = [];
      return { ...request, status: "declined" as const };
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { skills: typeof skills }) => Promise<T>
    ): Promise<T> => await action({ skills }),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <SkillsPage
        onTryInChat={(text) => {
          tried.push(text);
        }}
        opportunity={
          from === undefined
            ? undefined
            : Promise.resolve({ state: "ready", data: from })
        }
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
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
  await settle();
  return { calls, saved, tried };
};

/** The calls that change something, in order: no reads. */
const changes = (calls: readonly string[]): string[] =>
  calls.filter((call) => call !== "overview" && !call.startsWith("read "));

/** Clicks `target`, then lets the page settle. */
const press = async (target: HTMLElement | null | undefined): Promise<void> => {
  if (target === null || target === undefined) {
    throw new Error("Nothing to press");
  }
  await act(async () => {
    target.click();
    await Promise.resolve();
  });
  await settle();
};

/** The buttons whose text is `label`, in page order. */
const buttons = (label: string, within: ParentNode = document): HTMLElement[] =>
  [...within.querySelectorAll<HTMLElement>("button")].filter(
    (each) => each.textContent === label
  );

/** The open skill dialog, or null while none is. */
const dialog = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[role="dialog"]');

/** The open dialog's words. */
const dialogText = (): string => dialog()?.textContent ?? "";

/** Presses the open dialog's button `label`. */
const inDialog = async (label: string): Promise<void> => {
  const found = dialog();
  if (found === null) {
    throw new Error("No dialog");
  }
  await press(buttons(label, found)[0]);
};

/** Closes the open dialog with the close button in its corner. */
const closeDialog = async (): Promise<void> => {
  await press(
    dialog()?.querySelector<HTMLElement>('button[aria-label="Close"]') ??
      undefined
  );
};

/** The card in the spotlight, or else the row on the shown tab, that opens `name`. */
const card = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("[data-card-open]")].find(
    (each) => each.textContent === name
  ) ??
  [...document.querySelectorAll<HTMLElement>("[data-skill-row]")].find(
    (each) => each.querySelector("[data-row-title]")?.textContent === name
  );

/** The titles of the spotlight's cards, in order. */
const cards = (): string[] =>
  [...document.querySelectorAll<HTMLElement>("[data-card-open]")].map(
    (each) => each.textContent
  );

/** The titles of the rows on the shown tab, in order. */
const rows = (): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[role="tabpanel"] [data-skill-row] [data-row-title]'
    ),
  ].map((each) => each.textContent);

/** The row of `name` on the shown tab. */
const row = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("[data-skill-row]")].find(
    (each) => each.querySelector("[data-row-title]")?.textContent === name
  );

/** The open dialog's title: the skill's as people read it, and "Skill" after it. */
const title = (): string | undefined =>
  dialog()?.querySelector("h2")?.textContent;

/** Opens the "…" of the skill read in the dialog. */
const more = async (): Promise<void> => {
  await press(
    dialog()?.querySelector<HTMLElement>('[aria-label^="More, "]') ?? undefined
  );
};

/** The menu item `label` of the open menu. */
const menuItem = (label: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (each) => each.textContent === label
  );

/** The open alert dialog's answer whose text starts with `text`. */
const answer = (text: string): HTMLElement | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button'),
  ].find((each) => each.textContent.startsWith(text));

/** The open dialog's field labelled `label`. */
const field = (label: string): HTMLInputElement | HTMLTextAreaElement => {
  const named = [
    ...document.querySelectorAll<HTMLLabelElement>('[role="dialog"] label'),
  ].find((each) => each.textContent.trim() === label);
  const found = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[id="${named?.htmlFor ?? ""}"]`
  );
  if (found === null) {
    throw new Error(`No ${label} field`);
  }
  return found;
};

/** Sets `value` in the field labelled `label`, as React hears a person type it. */
const enter = async (label: string, value: string): Promise<void> => {
  const target = field(label);
  await act(async () => {
    const prototype = Reflect.getPrototypeOf(target) ?? {};
    Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      target,
      value
    );
    target.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
};

/** Chooses the tab `label`. */
const tab = async (label: string): Promise<void> => {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="tab"]'),
  ].find((each) => each.textContent.startsWith(label));
  await act(async () => {
    found?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    found?.click();
    await Promise.resolve();
  });
  await settle();
};

/** The scope tab that is chosen. */
const chosenTab = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');

describe("the skills page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("spotlights the skills in use as cards with a miniature of their own instructions, never their YAML", async () => {
    const { calls } = await shown({ admin: false });
    const page = document.body.textContent;
    expect({
      featured: page.includes("Featured"),
      cards: cards(),
      rows: rows(),
      miniature: page.includes("Ask for the deadline"),
      heading: page.includes("Quoting a tender"),
      company: page.includes("File every receipt."),
      yaml: page.includes("---") || page.includes("name: "),
      editor: document.querySelector("textarea"),
      reads: calls.filter((call) => call.startsWith("read ")).toSorted(),
    }).toStrictEqual({
      featured: true,
      cards: ["File expenses", "Quote a tender", "Plan a trip"],
      rows: [],
      miniature: true,
      heading: true,
      company: true,
      yaml: false,
      editor: null,
      reads: [
        "read company file-expenses",
        "read own plan-a-trip",
        "read own quote-a-tender",
      ],
    });
  });

  it("opens the person's own skill as a document: its tool's mark, its title, when Grasp uses it, its instructions as Markdown and one quiet line of facts", async () => {
    await shown({ admin: false });
    await press(card("Quote a tender"));
    const text = dialogText();
    const foot = [
      ...(dialog()?.querySelectorAll('[data-slot="dialog-footer"] button') ??
        []),
    ].map((each) => each.textContent);
    await more();
    const offered = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].map((each) => each.textContent);
    expect({
      title: title(),
      mark: dialog()
        ?.querySelector('[data-slot="brand-icon"]')
        ?.getAttribute("aria-hidden"),
      heading: dialog()?.querySelector("h3")?.textContent,
      bold: dialog()?.querySelector("strong")?.textContent,
      description: text.includes("When a tender comes in"),
      facts: text.includes("Yours · Version 2 · Needs Microsoft"),
      yaml: text.includes("---") || text.includes("requires:"),
      foot,
      offered,
    }).toStrictEqual({
      title: "Quote a tender Skill",
      mark: "true",
      heading: "Quoting a tender",
      bold: "deadline",
      description: true,
      facts: true,
      yaml: false,
      foot: ["Delete", "Try in chat"],
      offered: ["Edit", "Share with the company"],
    });
  });

  it("tries a skill in the chat: its name in the box, the chat open, the dialog closed", async () => {
    const { tried } = await shown({ admin: false });
    await press(card("Plan a trip"));
    await inDialog("Try in chat");
    expect({ tried, open: dialog() === null }).toStrictEqual({
      tried: ["Use the Plan a trip skill: "],
      open: true,
    });
  });

  it("opens a company skill to read, and lets an admin retire it", async () => {
    const { calls } = await shown({ admin: true });
    await press(card("File expenses"));
    const text = dialogText();
    const edit = buttons("Edit").length;
    await inDialog("Retire");
    await press(answer("Retire"));
    expect({
      // A `##` under the dialog's own h2 and the Markdown's `#` at h3.
      heading: dialog()?.querySelector("h4")?.textContent,
      read: text.includes("File every receipt."),
      inUse: text.includes("Version 1"),
      edit,
      calls: changes(calls),
    }).toStrictEqual({
      heading: "Filing",
      read: true,
      inUse: true,
      edit: 0,
      calls: ["retire file-expenses"],
    });
  });

  it("offers no Retire on a company skill to someone who isn't an admin", async () => {
    await shown({ admin: false });
    await press(card("File expenses"));
    expect(buttons("Retire")).toStrictEqual([]);
  });

  it("writes a new skill as fields, saved as a SKILL.md, and opens it to read", async () => {
    const { calls, saved } = await shown({ admin: false });
    await press(buttons("New skill")[0]);
    const before = buttons("Save")[0]?.hasAttribute("disabled");
    await enter("Name", "Wöchentlicher Report ");
    const typed = field("Name").value;
    await enter("When Grasp uses this", "When the week: ends");
    await enter("Instructions", "1. Collect\n2. Send");
    await inDialog("Save");
    expect({
      before,
      typed,
      calls: changes(calls),
      saved,
      reading: title(),
    }).toStrictEqual({
      before: true,
      typed: "wochentlicher-report-",
      calls: ["save name: wochentlicher-report"],
      saved: [
        [
          "---",
          "name: wochentlicher-report",
          'description: "When the week: ends"',
          "---",
          "",
          "1. Collect",
          "2. Send",
          "",
        ].join("\n"),
      ],
      reading: "Quote a tender Skill",
    });
  });

  it("edits the person's own skill in the composer, keeping what the fields don't show", async () => {
    const { saved } = await shown({ admin: false });
    await press(card("Quote a tender"));
    await more();
    await press(menuItem("Edit"));
    const composing = title();
    const fields = {
      name: field("Name").value,
      locked: field("Name").readOnly,
      description: field("When Grasp uses this").value,
      body: field("Instructions").value,
    };
    await enter("When Grasp uses this", "When a tender arrives");
    await inDialog("Save");
    expect({ composing, fields, saved }).toStrictEqual({
      composing: "Edit skill",
      fields: {
        name: "quote-a-tender",
        locked: true,
        description: "When a tender comes in",
        body: "# Quoting a tender\n\n- Ask for the **deadline**\n- Check the margin",
      },
      saved: [
        [
          "---",
          "name: quote-a-tender",
          "description: When a tender arrives",
          "requires:",
          "  connections: [ microsoft ]",
          "---",
          "",
          "# Quoting a tender",
          "",
          "- Ask for the **deadline**",
          "- Check the margin",
          "",
        ].join("\n"),
      ],
    });
  });

  it("says why core refused a save, and keeps the composer", async () => {
    await shown({ admin: false, refusal: "That isn't a task or a skill." });
    await press(buttons("New skill")[0]);
    await enter("Name", "a-skill");
    await enter("When Grasp uses this", "Always");
    await inDialog("Save");
    expect({
      said: dialogText().includes("That isn't a task or a skill."),
      kept: field("Name").value,
    }).toStrictEqual({ said: true, kept: "a-skill" });
  });

  it("shares the person's skill with the company and a team, and says where each share stands", async () => {
    const { calls } = await shown({ admin: false, teams: [sales] });
    await press(card("Quote a tender"));
    await more();
    const offered = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].map((each) => each.textContent);
    await press(menuItem("Share with the company"));
    await more();
    const again = menuItem("Waiting for an admin")?.getAttribute(
      "aria-disabled"
    );
    await press(menuItem("Share with Sales"));
    const text = dialogText();
    expect({
      offered,
      again,
      calls: changes(calls),
      forCompany: text.includes("For everyone in the company"),
      forTeam: text.includes("For the team Sales"),
      states: [...(dialog()?.querySelectorAll('[data-slot="badge"]') ?? [])]
        .map((badge) => badge.textContent)
        .filter((words) => words === "Waiting for an admin"),
    }).toStrictEqual({
      offered: ["Edit", "Share with the company", "Share with Sales"],
      again: "true",
      calls: ["share quote-a-tender@2", "share quote-a-tender@2 with t-1"],
      forCompany: true,
      forTeam: true,
      states: ["Waiting for an admin", "Waiting for an admin"],
    });
  });

  it("tells the person where their newest share of a skill stands for each audience", async () => {
    await shown({
      admin: false,
      existing: [
        {
          ...shareOf("quote-a-tender"),
          status: "approved",
          version: 3,
          inUse: true,
        },
        {
          ...shareOf("quote-a-tender", {
            kind: "team",
            team: { id: "t-1", name: "Sales" },
          }),
          status: "declined",
        },
        { ...shareOf("quote-a-tender"), id: "older", status: "declined" },
        { ...shareOf("plan-a-trip"), outdated: true },
      ],
    });
    await press(card("Quote a tender"));
    const states = [
      ...(dialog()?.querySelectorAll('[data-slot="badge"]') ?? []),
    ].map((badge) => badge.textContent);
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const { calls } = await shown({
      admin: false,
      existing: [{ ...shareOf("plan-a-trip"), outdated: true }],
    });
    await press(card("Plan a trip"));
    await more();
    await press(menuItem("Share this version instead"));
    expect({ states, calls: changes(calls) }).toStrictEqual({
      states: ["Added to the company's skills.", "Declined"],
      calls: ["share plan-a-trip@1"],
    });
  });

  it("deletes the person's skill once they confirm, and closes it", async () => {
    const { calls } = await shown({ admin: false });
    await press(card("Plan a trip"));
    await inDialog("Delete");
    await press(answer("Delete for good"));
    expect({
      calls: changes(calls),
      open: dialog() === null,
      listed: card("Plan a trip") !== undefined,
    }).toStrictEqual({
      calls: ["remove plan-a-trip"],
      open: true,
      listed: false,
    });
  });

  it("shows skills proposed from the person's runs as drafts, adds one and dismisses another", async () => {
    const { calls } = await shown({
      admin: false,
      proposed: [
        proposalOf("key-1", "weekly-report"),
        proposalOf("key-2", "monthly-report"),
      ],
    });
    const page = document.body.textContent;
    const proposedTab = [
      ...document.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((each) => each.textContent.startsWith("Proposed"))?.textContent;
    const spotlit = cards();
    await press(card("Weekly report"));
    const read = dialogText();
    await inDialog("Add skill");
    const added = title();
    await closeDialog();
    await press(card("Monthly report"));
    await inDialog("Dismiss");
    expect({
      shelf: page.includes("Needs your review, and featured"),
      spotlit,
      draft: page.includes("Draft · proposed"),
      proposedTab,
      basis: read.includes(
        "From your last 2 runs of send-report, version 3, which all succeeded"
      ),
      text: read.includes("Ask which week."),
      added,
      shelfAfter: document.body.textContent.includes("Needs your review"),
      calls: changes(calls),
    }).toStrictEqual({
      shelf: true,
      spotlit: ["Weekly report", "Monthly report", "File expenses"],
      draft: true,
      proposedTab: "Proposed2",
      basis: true,
      text: true,
      added: "Weekly report Skill",
      shelfAfter: false,
      calls: ["accept key-1", "dismiss key-2"],
    });
  });

  it("shows an admin a share waiting with its exact text, what approving replaces and who asked, and approves it", async () => {
    const { calls } = await shown({ admin: true });
    const page = document.body.textContent;
    await press(card("Close the month"));
    const text = dialogText();
    await inDialog("Approve");
    expect({
      shelf: page.includes("Needs your review, and featured"),
      steps: text.includes("Steps."),
      replaces: text.includes(
        "Approving it replaces Grasp's own skill close-the-month for everyone."
      ),
      asker: text.includes("Asked by Anna"),
      calls: changes(calls),
      gone: card("Close the month"),
    }).toStrictEqual({
      shelf: true,
      steps: true,
      replaces: true,
      asker: true,
      calls: ["approve share-1"],
      gone: undefined,
    });
  });

  it("declines a team's share from its card's menu, having said what approving would replace for the team", async () => {
    const { calls } = await shown({
      admin: true,
      waiting: {
        ...request,
        audience: { kind: "team", team: { id: "t-1", name: "Sales" } },
        replaces: "company",
      },
    });
    await press(card("Close the month"));
    const text = dialogText();
    await closeDialog();
    await press(
      document.querySelector<HTMLElement>(
        '[aria-label="More, Close the month"]'
      )
    );
    await press(menuItem("Decline"));
    await tab("Approvals");
    expect({
      team: text.includes("For the team Sales"),
      replaces: text.includes(
        "Approving it replaces the company's own skill close-the-month for the members of Sales."
      ),
      calls: changes(calls),
      none: document.body.textContent.includes(
        "Nobody is waiting for you to decide a share."
      ),
    }).toStrictEqual({
      team: true,
      replaces: true,
      calls: ["decline share-1"],
      none: true,
    });
  });

  it("says why core refused an approval, after reading the page again", async () => {
    const { calls } = await shown({
      admin: true,
      approveRefusal: "Out of reach.",
    });
    await press(card("Close the month"));
    await inDialog("Approve");
    expect({
      said: document.body.textContent.includes("Out of reach."),
      calls: changes(calls),
      gone: card("Close the month"),
    }).toStrictEqual({
      said: true,
      calls: ["approve share-1"],
      gone: undefined,
    });
  });

  it("opens the composer with the skill drafted for an opportunity, saved as the admin's own", async () => {
    const { calls } = await shown({
      admin: true,
      from: {
        routine: "work-1",
        evidence: "drawing-1",
        name: "beantwoorden van klantvragen: één per dag",
        team: "team-1",
        steps: ["Read the question", "Answer from the handbook"],
        casesPerWeek: null,
        hoursPerWeek: null,
        basis: "described",
        seen: null,
        differs: null,
        form: "skill",
        covers: null,
        setup: [],
        personApproves: [2],
        dismissed: false,
      },
    });
    const drafted = {
      name: field("Name").value,
      description: field("When Grasp uses this").value,
      body: field("Instructions").value,
    };
    await inDialog("Save");
    expect({ drafted, calls: changes(calls) }).toStrictEqual({
      drafted: {
        name: "beantwoorden-van-klantvragen-een-per-dag",
        description:
          "How we handle “Beantwoorden van klantvragen: één per dag”, step by step.",
        body: [
          "# Beantwoorden van klantvragen: één per dag",
          "",
          "1. Read the question",
          "2. Answer from the handbook (a person approves this step)",
        ].join("\n"),
      },
      calls: ["save name: beantwoorden-van-klantvragen-een-per-dag"],
    });
  });

  it("lists a team's skill once for an admin in the team, reads it without asking core for its text, and retires it for its team", async () => {
    const { calls } = await shown({
      admin: true,
      company: [],
      teams: [sales],
      team: [
        {
          name: "pitch-a-client",
          version: 3,
          description: "Pitch",
          team: sales,
        },
      ],
      teamSkills: [
        { team: sales, name: "pitch-a-client", version: 3, onItsWay: null },
        {
          team: { id: "t-2", name: "Legal" },
          name: "check-a-contract",
          version: 2,
          onItsWay: "retirement",
        },
      ],
    });
    await tab("Teams");
    const listed = rows();
    await press(card("Pitch a client"));
    const text = dialogText();
    await inDialog("Retire");
    await press(answer("Retire"));
    await closeDialog();
    await press(card("Check a contract"));
    expect({
      listed,
      note: text.includes("can't be opened here yet"),
      inUse: text.includes("Sales, version 3"),
      description: text.includes("Pitch"),
      retiring: dialogText().includes(
        "Legal, version 2; being taken out of use"
      ),
      retireOffered: buttons("Retire").length,
      calls: calls.filter((call) => call !== "overview"),
    }).toStrictEqual({
      listed: ["Pitch a client", "Check a contract"],
      note: true,
      inUse: true,
      description: true,
      retiring: true,
      retireOffered: 0,
      calls: [
        "read own quote-a-tender",
        "read own plan-a-trip",
        "retire pitch-a-client for t-1",
      ],
    });
  });

  it("finds skills by their name, as written or as their card reads it, or what they are for, and says when none is", async () => {
    await shown({ admin: false });
    await act(async () => {
      const search = document.querySelector<HTMLInputElement>(
        '[aria-label="Search skills"]'
      );
      if (search === null) {
        throw new Error("No search");
      }
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(search, "a trip");
      search.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await settle();
    const found = rows();
    const spotlit = cards();
    await act(async () => {
      const search = document.querySelector<HTMLInputElement>(
        '[aria-label="Search skills"]'
      );
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(search, "zebra");
      search?.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await settle();
    expect({
      found,
      none: document.body.textContent.includes(
        "No skill is called or described as “zebra”"
      ),
      spotlit,
    }).toStrictEqual({ found: ["Plan a trip"], none: true, spotlit: [] });
  });

  it("lists a tab's skills as rows with their tool's mark, the first six and a line that shows the rest", async () => {
    await shown({
      admin: false,
      more: [
        "check-hubspot-deals",
        "answer-a-complaint",
        "close-the-books",
        "draft-a-brief",
        "file-a-claim",
        "greet-a-client",
        "hire-a-person",
      ].map((name) => ({ name, version: 1, description: `For ${name}` })),
    });
    await tab("Mine");
    const first = rows();
    const line = buttons("See File a claim, Greet a client, and 1 more");
    const marks = {
      hubspot:
        row("Check hubspot deals")?.querySelector(
          '[data-slot="brand-icon"]'
        ) !== null,
      microsoft:
        row("Quote a tender")?.querySelector('[data-slot="brand-icon"]') !==
        null,
      document: row("Plan a trip")?.querySelector<HTMLElement>(
        '[data-slot="icon-tile"]'
      )?.dataset.variant,
    };
    const said = [
      ...document.querySelectorAll<HTMLElement>('[role="tabpanel"] button'),
    ]
      .map((each) => each.textContent)
      .filter((words) => words.startsWith("See "));
    await press(line[0]);
    expect({
      first,
      line: line.length,
      marks,
      said,
      all: rows().length,
      after: buttons("See File a claim, Greet a client, and 1 more").length,
    }).toStrictEqual({
      first: [
        "Quote a tender",
        "Plan a trip",
        "Check hubspot deals",
        "Answer a complaint",
        "Close the books",
        "Draft a brief",
      ],
      line: 1,
      marks: { hubspot: true, microsoft: true, document: "tinted" },
      said: ["See File a claim, Greet a client, and 1 more"],
      all: 9,
      after: 0,
    });
  });

  it("moves along its scopes with the arrow keys, Home and End, the chosen one the row's one tab stop", async () => {
    await shown({ admin: true });
    const key = async (name: string) => {
      await act(async () => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: name, bubbles: true })
        );
        await Promise.resolve();
      });
      await settle();
      return {
        chosen: chosenTab()?.textContent,
        focused: document.activeElement === chosenTab(),
      };
    };
    act(() => {
      chosenTab()?.focus();
    });
    const steps = [
      await key("ArrowRight"),
      await key("End"),
      await key("ArrowRight"),
      await key("ArrowLeft"),
    ];
    expect({
      steps,
      stops: document.querySelectorAll('[role="tab"][tabindex="0"]').length,
      panel: document
        .querySelector('[role="tabpanel"]')
        ?.getAttribute("aria-labelledby"),
    }).toStrictEqual({
      steps: [
        { chosen: "Company", focused: true },
        { chosen: "Approvals1", focused: true },
        { chosen: "All", focused: true },
        { chosen: "Approvals1", focused: true },
      ],
      stops: 1,
      panel: chosenTab()?.id,
    });
  });

  it("offers Try again when the page can't be read at first, and shows it once it can", async () => {
    const { calls } = await shown({ admin: false, overviewRefusals: [1] });
    const refused = document.body.textContent.includes(
      "Grasp can't be reached"
    );
    await press(buttons("Try again")[0]);
    expect({
      refused,
      overviews: calls.filter((call) => call === "overview").length,
      own: card("Quote a tender") !== undefined,
    }).toStrictEqual({ refused: true, overviews: 2, own: true });
  });
});
