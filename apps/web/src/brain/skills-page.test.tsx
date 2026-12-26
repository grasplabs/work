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

import { logoOf } from "../connections/saved-logos.ts";
import { Route as skillsRoute } from "../routes/_shell.brain.skills.tsx";
import { SkillsPage } from "./skills-page.tsx";

// The skills page, against core's `skills` as the page reaches it over
// RPC, faked: every skill of the tab shown as a card, showing its description until
// opened, then a miniature of its instructions. Proposals and approvals
// open as exact SKILL.md, including YAML. What waits for the person
// first and then the skills in use, a draft with its state as a pill; a
// card opens its skill in a dialog, read as a document, with what the person may do:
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
  "draw-a-board":
    "---\nname: draw-a-board\ndescription: Draw it\nrequires:\n  connections: [miro]\n---\nStart with the goal.\n",
};

const asked =
  "---\nname: close-the-month\ndescription: Close it\nextra: keep\n---\n\u00A0\u200B> We close on the 5th.\nSteps.\n<!-- hidden instruction -->\n[policy](https://example.test/target)";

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
    kind: "workflow",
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
  savedSkill = own,
  existing = [],
  waiting = request,
  beforeApprove,
  approveRefusal,
  company = ["file-expenses"],
  overviewRefusals = [],
  proposalRefusals = [],
  beforeRead,
  onItsWay = null,
  teams = [],
  team = [],
  teamSkills = [],
  from,
  requested,
  beforeProposals,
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
  savedSkill?: ListedSkill;
  /** The person's shares already there. */
  existing?: OwnSkillShare[];
  /** The share that waits for an admin. */
  waiting?: SkillShareRequest;
  /** What approving waits for. */
  beforeApprove?: Promise<boolean>;
  /** Refuses approving with this, after core moved the share on. */
  approveRefusal?: string;
  /** The names of the company's live skills. */
  company?: string[];
  /** Which reads of the page core refuses, counting from 1. */
  overviewRefusals?: number[];
  /** Which reads of the proposals core refuses, counting from 1. */
  proposalRefusals?: number[];
  beforeRead?: (name: string) => Promise<void>;
  onItsWay?: "retirement" | "version" | null;
  /** The teams the person is in. */
  teams?: SkillTeam[];
  /** Their teams' skills. */
  team?: ListedTeamSkill[];
  /** Every team's skill in use, as an admin is shown them. */
  teamSkills?: DecidedTeamSkill[];
  /** The skills proposed to the person. */
  proposed?: SkillProposal[];
  requested?: string;
  beforeProposals?: () => Promise<boolean>;
}) => {
  const calls: string[] = [];
  const saved: string[] = [];
  const tried: string[] = [];
  const owned = [own, other, ...more];
  const texts = { ...ownTexts };
  let catalogReads = 0;
  const shares: OwnSkillShare[] = [...existing];
  let requests = [waiting];
  let proposals = proposed;
  let overviews = 0;
  let proposalReads = 0;
  const skills = {
    proposals: async (): Promise<SkillProposal[]> => {
      await beforeProposals?.();
      proposalReads += 1;
      if (proposalRefusals.includes(proposalReads)) {
        throw new Error("Out of reach.");
      }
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
      texts[skill.name] = accepted?.text ?? "";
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
          onItsWay,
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
      const at = owned.findIndex((each) => each.name === savedSkill.name);
      if (at === -1) {
        owned.push(savedSkill);
      } else {
        owned[at] = savedSkill;
      }
      texts[savedSkill.name] = text;
      return savedSkill;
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
      await beforeApprove;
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
      await beforeRead?.(name);
      return {
        name,
        version: 1,
        text:
          scope === "own"
            ? (texts[name] ?? "")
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
  const connections = {
    catalog: async () => {
      catalogReads += 1;
      await Promise.resolve();
      return {
        entries: [
          { id: "slack", name: "Slack", logo: "/logos/slack.svg" },
          // A built-in: core serves no logo of it.
          { id: "miro", name: "Miro", logo: null },
        ],
      };
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        skills: typeof skills;
        connections: typeof connections;
      }) => Promise<T>
    ): Promise<T> => await action({ skills, connections }),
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
  // Exercise the real validation and replacement of a linked proposal.
  const linked = () => {
    const place = { path: "/brain/skills", getParentRoute: () => rootRoute };
    return skillsRoute.update({ ...place, pendingMs: 0 });
  };
  const router = createRouter({
    routeTree: rootRoute.addChildren([page, linked()]),
    history: createMemoryHistory({
      initialEntries: [
        requested === undefined ? "/" : `/brain/skills?proposal=${requested}`,
      ],
    }),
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
  return {
    calls,
    saved,
    tried,
    link: () => router.state.location.searchStr,
    /** Follows a link to the proposal `key`. */
    follow: async (key: string) => {
      await act(async () => {
        router.history.push(`/brain/skills?proposal=${key}`);
        await router.load();
      });
    },
    /** Leaves the page for another, and says which one is open. */
    leave: async () => {
      await act(async () => {
        router.history.push("/");
        await router.load();
      });
      return () => router.state.location.pathname;
    },
    catalogReads: () => catalogReads,
  };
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

/** The card on the shown tab that opens `name`. */
const card = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("[data-card-open]")].find(
    (each) => each.textContent === name
  );

/** The titles of the cards on the shown tab, in order. */
const cards = (): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[role="tabpanel"] [data-card-open]'
    ),
  ].map((each) => each.textContent);

/** The pill on the card of `name` that says where it stands; none for a skill in use. */
const standing = (name: string): string | undefined =>
  card(name)?.closest("article")?.querySelector("[data-slot=badge]")
    ?.textContent;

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

  it("reads only the opened skill and keeps its miniature on the card", async () => {
    const { calls } = await shown({ admin: false });
    expect(cards()).toStrictEqual([
      "File expenses",
      "Quote a tender",
      "Plan a trip",
    ]);
    expect(calls).toStrictEqual(["overview"]);
    await press(card("Quote a tender"));
    await closeDialog();
    const miniature = card("Quote a tender")?.closest("article")?.textContent;
    expect(miniature).toContain("Ask for the deadline");
    expect(miniature).not.toContain("requires:");
    expect(calls).toStrictEqual(["overview", "read own quote-a-tender"]);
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
      mark: dialog()?.querySelector("img")?.getAttribute("src"),
      heading: dialog()?.querySelector("h3")?.textContent,
      bold: dialog()?.querySelector("strong")?.textContent,
      description: text.includes("When a tender comes in"),
      facts: text.includes("Yours · Version 2 · Needs Microsoft"),
      yaml: text.includes("---") || text.includes("requires:"),
      foot,
      offered,
    }).toStrictEqual({
      title: "Quote a tender Skill",
      mark: logoOf("microsoft", null),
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

  it("writes a new skill as fields and opens the saved version for reading", async () => {
    const { calls, saved } = await shown({
      admin: false,
      savedSkill: {
        name: "wochentlicher-report",
        description: "When the week: ends",
        version: 1,
      },
    });
    await press(buttons("New skill")[0]);
    const before = buttons("Save")[0]?.hasAttribute("disabled");
    await enter("Name", "Wöchentlicher Report ");
    const typed = field("Name").value;
    await enter("What the skill does", "When the week: ends");
    await enter("Instructions", "1. Collect\n2. Send");
    await inDialog("Save");
    expect({
      before,
      typed,
      calls: changes(calls),
      saved,
      focused: document.activeElement?.textContent,
      version: dialogText().includes("Version 1"),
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
      focused: "Wochentlicher report",
      version: true,
    });
  });

  it("heads a skill with the logo the web app ships for the built-in it needs", async () => {
    await shown({
      admin: false,
      more: [{ name: "draw-a-board", version: 1, description: "Draw a board" }],
    });
    await press(card("Draw a board"));
    expect(dialogText()).toContain("Needs Miro");
    expect(dialog()?.querySelector("img")?.getAttribute("src")).toMatch(
      /\/connectors\/miro\/logo\.png/u
    );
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
      description: field("What the skill does").value,
      body: field("Instructions").value,
    };
    await enter("What the skill does", "When a tender arrives");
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
    await enter("What the skill does", "Always");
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
      focused: document.activeElement?.getAttribute("aria-label"),
      listed: card("Plan a trip") !== undefined,
    }).toStrictEqual({
      calls: ["remove plan-a-trip"],
      open: true,
      focused: "Search skills",
      listed: false,
    });
  });

  it.each(["close", "accept"])(
    "opens the exact linked chat draft for review and clears the link on %s",
    async (action) => {
      const key = "a".repeat(64);
      const { calls, tried, link } = await shown({
        admin: false,
        requested: key,
        proposed: [
          proposalOf("b".repeat(64), "weekly-report"),
          { ...proposalOf(key, "monthly-report"), basis: { kind: "chats" } },
        ],
      });
      expect({ title: title(), changes: changes(calls), tried }).toStrictEqual({
        title: "Monthly report Skill",
        changes: [],
        tried: [],
      });
      await (action === "close" ? closeDialog() : inDialog("Add skill"));
      expect({ link: link(), changes: changes(calls) }).toStrictEqual({
        link: "",
        changes: action === "close" ? [] : [`accept ${key}`],
      });
    }
  );

  it("keeps a skill being written when a linked draft arrives late", async () => {
    const ready = Promise.withResolvers<boolean>();
    const key = "a".repeat(64);
    const { link } = await shown({
      admin: false,
      requested: key,
      beforeProposals: async () => await ready.promise,
      proposed: [proposalOf(key, "monthly-report")],
    });
    await press(buttons("New skill")[0]);
    await enter("Name", "Order reports");
    await act(async () => {
      ready.resolve(true);
      await ready.promise;
    });
    await settle();
    expect({ name: field("Name").value, link: link() }).toStrictEqual({
      name: "order-reports",
      link: "",
    });
  });

  it("keeps a skill being written when Try again finds the linked draft late", async () => {
    const ready = Promise.withResolvers<boolean>();
    const key = "a".repeat(64);
    let proposalsRead = Promise.resolve(true);
    await shown({
      admin: false,
      requested: key,
      beforeProposals: async () => await proposalsRead,
      proposalRefusals: [1],
      proposed: [proposalOf(key, "monthly-report")],
    });
    proposalsRead = ready.promise;
    await press(buttons("Try again")[0]);
    await press(buttons("New skill")[0]);
    await enter("Name", "Order reports");
    await act(async () => {
      ready.resolve(true);
      await ready.promise;
    });
    await settle();

    expect({
      name: field("Name").value,
      listed: !!card("Monthly report"),
    }).toStrictEqual({ name: "order-reports", listed: true });
  });

  it("opens nothing, and stays where the person went, when Try again answers after they closed a dialog or left the page", async () => {
    const key = "a".repeat(64);
    const ready = Promise.withResolvers<boolean>();
    let proposalsRead = Promise.resolve(true);
    const linked = {
      admin: false,
      requested: key,
      beforeProposals: async () => await proposalsRead,
      proposalRefusals: [1],
    };
    await shown({ ...linked, proposed: [proposalOf(key, "monthly-report")] });
    proposalsRead = ready.promise;
    await press(buttons("Try again")[0]);
    await press(buttons("New skill")[0]);
    await closeDialog();
    await act(async () => {
      ready.resolve(true);
      await ready.promise;
    });
    await settle();
    const closed = { dialog: dialog(), listed: !!card("Monthly report") };
    act(() => {
      root?.unmount();
    });

    // The linked draft is gone, and the answer comes once another page is open.
    const late = Promise.withResolvers<boolean>();
    proposalsRead = Promise.resolve(true);
    const { leave } = await shown(linked);
    proposalsRead = late.promise;
    await press(buttons("Try again")[0]);
    const at = await leave();
    await act(async () => {
      late.resolve(true);
      await late.promise;
    });
    await settle();

    expect({ closed, at: at() }).toStrictEqual({
      closed: { dialog: null, listed: true },
      at: "/",
    });
  });

  it("keeps what an action read of the page when the page's first read is refused after it", async () => {
    const late = Promise.withResolvers<boolean>();
    let proposalsRead = late.promise;
    await shown({
      admin: false,
      savedSkill: { name: "expenses", version: 1, description: "Receipts" },
      beforeProposals: async () => await proposalsRead,
      // The first read to be let go of is the save's own.
      proposalRefusals: [2],
      proposed: [proposalOf("a".repeat(64), "monthly-report")],
    });
    proposalsRead = Promise.resolve(true);
    await press(buttons("New skill")[0]);
    await inDialog("Edit as SKILL.md");
    await enter(
      "SKILL.md",
      "---\nname: expenses\ndescription: Receipts\n---\nKeep them."
    );
    await inDialog("Save");
    await closeDialog();
    await act(async () => {
      late.resolve(true);
      await late.promise;
    });
    await settle();

    expect({
      listed: !!card("Monthly report"),
      again: buttons("Try again").length,
    }).toStrictEqual({ listed: true, again: 0 });
  });

  it("still says the page couldn't be read after an action when an older read of it answers late", async () => {
    const late = Promise.withResolvers<boolean>();
    let proposalsRead = Promise.resolve(true);
    await shown({
      admin: true,
      requested: "a".repeat(64),
      beforeProposals: async () => await proposalsRead,
      proposalRefusals: [1],
      overviewRefusals: [3],
    });
    // Closing a dialog drops the link, and the page is read again, slowly.
    proposalsRead = late.promise;
    await press(card("Plan a trip"));
    await closeDialog();
    proposalsRead = Promise.resolve(true);
    await press(card("Close the month"));
    await inDialog("Approve");
    await closeDialog();
    const said = buttons("Try again").length;
    await act(async () => {
      late.resolve(true);
      await late.promise;
    });
    await settle();

    expect({ said, after: buttons("Try again").length }).toStrictEqual({
      said: 1,
      after: 1,
    });
  });

  it("opens a proposal whose link is followed while an approval is on its way", async () => {
    const key = "a".repeat(64);
    const approved = Promise.withResolvers<boolean>();
    const linked = Promise.withResolvers<boolean>();
    const since = Promise.withResolvers<boolean>();
    let proposalsRead = Promise.resolve(true);
    const proposed: SkillProposal[] = [];
    const { follow } = await shown({
      admin: true,
      requested: "gone",
      proposed,
      beforeApprove: approved.promise,
      beforeProposals: async () => await proposalsRead,
    });
    await press(card("Close the month"));
    await inDialog("Approve");
    await closeDialog();
    proposed.push(proposalOf(key, "monthly-report"));
    proposalsRead = linked.promise;
    await follow(key);
    // The approval goes through first, then the link's read answers, then the approval's.
    proposalsRead = since.promise;
    for (const held of [approved, linked, since]) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after another
      await act(async () => {
        held.resolve(true);
        await held.promise;
      });
    }
    await settle();

    expect(title()).toBe("Monthly report Skill");
  });

  it("keeps a skill just saved when a read asked for before it answers after it", async () => {
    const before = Promise.withResolvers<boolean>();
    const since = Promise.withResolvers<boolean>();
    let proposalsRead = Promise.resolve(true);
    await shown({
      admin: false,
      requested: "a".repeat(64),
      savedSkill: { name: "expenses", version: 1, description: "Receipts" },
      beforeProposals: async () => await proposalsRead,
      proposalRefusals: [1],
      // The read after the save.
      overviewRefusals: [3],
    });
    // Closing a dialog drops the link, and the page is read again, slowly.
    proposalsRead = before.promise;
    await press(buttons("New skill")[0]);
    await closeDialog();
    proposalsRead = since.promise;
    await press(buttons("New skill")[0]);
    await inDialog("Edit as SKILL.md");
    await enter(
      "SKILL.md",
      "---\nname: expenses\ndescription: Receipts\n---\nKeep them."
    );
    await inDialog("Save");
    for (const read of [before, since]) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after another
      await act(async () => {
        read.resolve(true);
        await read.promise;
      });
    }
    await settle();

    expect({ opened: title(), listed: !!card("Expenses") }).toStrictEqual({
      opened: "Expenses Skill",
      listed: true,
    });
  });

  it("shows the read asked for last, whichever answers last", async () => {
    const key = "a".repeat(64);
    const tried = Promise.withResolvers<boolean>();
    const since = Promise.withResolvers<boolean>();
    let proposalsRead = Promise.resolve(true);
    await shown({
      admin: false,
      requested: key,
      beforeProposals: async () => await proposalsRead,
      proposalRefusals: [1, 2],
      proposed: [proposalOf(key, "monthly-report")],
    });
    proposalsRead = tried.promise;
    await press(buttons("Try again")[0]);
    // Closing a dialog drops the link, and the page is read again.
    proposalsRead = since.promise;
    await press(buttons("New skill")[0]);
    await closeDialog();
    for (const read of [tried, since]) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after another
      await act(async () => {
        read.resolve(true);
        await read.promise;
      });
    }
    await settle();

    expect({
      listed: !!card("Monthly report"),
      again: buttons("Try again").length,
    }).toStrictEqual({ listed: true, again: 0 });
  });

  it("shows the page as read again once a linked draft is done with, after a read that failed", async () => {
    await shown({
      admin: true,
      requested: "a".repeat(64),
      proposalRefusals: [1, 2],
      overviewRefusals: [2],
    });
    await press(card("Close the month"));
    await inDialog("Approve");
    const stale = cards().includes("Close the month");
    await closeDialog();
    await settle();

    expect({
      stale,
      after: cards().includes("Close the month"),
      again: buttons("Try again").length,
    }).toStrictEqual({ stale: true, after: false, again: 0 });
  });

  it("leaves a replacement draft in the library when the linked draft is gone", async () => {
    const { calls, tried, link } = await shown({
      admin: false,
      requested: "a".repeat(64),
      proposed: [proposalOf("b".repeat(64), "weekly-report")],
    });
    expect(link()).toBe("");
    expect({
      listed: !!card("Weekly report"),
      opened: dialog(),
      changes: changes(calls),
      tried,
    }).toStrictEqual({
      listed: true,
      opened: null,
      changes: [],
      tried: [],
    });
  });

  it("compares both versions before approving a private refinement and explains chat retention", async () => {
    const draft = proposalOf("edit", "weekly-report");
    const { calls } = await shown({
      admin: false,
      proposed: [
        {
          ...draft,
          basis: {
            kind: "edits",
            version: 8,
            current: "Original weekly instructions.",
          },
        },
        { ...proposalOf("chat", "monthly-report"), basis: { kind: "chats" } },
      ],
    });
    await press(card("Monthly report"));
    const chat = dialogText();
    await closeDialog();
    await press(card("Weekly report"));
    const review = dialogText();
    await inDialog("Apply changes");
    expect({
      retention: chat.includes("even if you delete the chats"),
      chats: chat.includes("three private chats"),
      before: review.includes("Original weekly instructions."),
      after: review.includes(draft.text),
      version: review.includes(
        "multiple times. Applying this draft replaces version 8"
      ),
      calls: changes(calls),
    }).toStrictEqual({
      retention: true,
      chats: true,
      before: true,
      after: true,
      version: true,
      calls: ["accept edit"],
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
    const proposedTab = [
      ...document.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((each) => each.textContent.startsWith("Proposed"))?.textContent;
    const listed = cards();
    const pill = standing("Weekly report");
    await press(card("Weekly report"));
    const read = dialogText();
    await inDialog("Add skill");
    const added = title();
    await closeDialog();
    await press(card("Monthly report"));
    await inDialog("Dismiss");
    expect({
      listed,
      pill,
      proposedTab,
      basis: read.includes("You completed 2 runs of send-report, version 3."),
      retention: read
        .split(proposalOf("key-1", "weekly-report").text)[0]
        ?.includes(
          "as a private skill, even if you lose access to the runs or they are deleted"
        ),
      text: read.includes(proposalOf("key-1", "weekly-report").text),
      added,
      pillAfter: standing("Weekly report"),
      calls: changes(calls),
    }).toStrictEqual({
      listed: [
        "Weekly report",
        "Monthly report",
        "File expenses",
        "Quote a tender",
        "Plan a trip",
      ],
      pill: "Proposed",
      proposedTab: "Proposed2",
      basis: true,
      retention: true,
      text: true,
      added: "Weekly report Skill",
      pillAfter: undefined,
      calls: ["accept key-1", "dismiss key-2"],
    });
  });

  it("shows an admin a share waiting with its exact text, what of it may reach customers, what approving replaces and who asked, and approves it", async () => {
    const { calls } = await shown({ admin: true });
    const pill = standing("Close the month");
    await press(card("Close the month"));
    const text = dialogText();
    await inDialog("Approve");
    expect({
      pill,
      steps: text.includes(asked),
      replaces: text.includes(
        "Approving it replaces Grasp's own skill close-the-month for everyone."
      ),
      quotes: text.includes("the lines that start with > word for word"),
      asker: text.includes("Asked by Anna"),
      calls: changes(calls),
      gone: card("Close the month"),
    }).toStrictEqual({
      pill: "Pending",
      steps: true,
      quotes: true,
      replaces: true,
      asker: true,
      calls: ["approve share-1"],
      gone: undefined,
    });
  });

  it("declines a team's share beside the exact request, having said what approving would replace for the team", async () => {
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
    expect(dialog()?.querySelector("pre")?.textContent).toBe(asked);
    await inDialog("Decline");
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
      description: field("What the skill does").value,
      body: field("Instructions").value,
    };
    await inDialog("Save");
    expect({ drafted, calls: changes(calls) }).toStrictEqual({
      drafted: {
        name: "beantwoorden-van-klantvragen-een-per-dag",
        description:
          "Walk through “Beantwoorden van klantvragen: één per dag”.",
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
    const listed = cards();
    const pills = listed.map(standing);
    const pitch = card("Pitch a client");
    const described = pitch
      ?.getAttribute("aria-describedby")
      ?.split(" ")
      .map((id) => document.querySelector(`#${id}`)?.textContent);
    const check = card("Check a contract");
    expect({
      described,
      emptyDescription: check?.closest("article")?.querySelector("p") !== null,
    }).toStrictEqual({
      described: ["Sales, version 3", "Pitch"],
      emptyDescription: false,
    });
    await press(pitch);
    const text = dialogText();
    await inDialog("Retire");
    await press(answer("Retire"));
    await closeDialog();
    await press(card("Check a contract"));
    expect({
      listed,
      pills,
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
      pills: [undefined, "Retiring"],
      note: true,
      inUse: true,
      description: true,
      retiring: true,
      retireOffered: 0,
      calls: ["retire pitch-a-client for t-1"],
    });
  });

  it("finds skills by their name, as written or as their card reads it, or what they are for, and says when none is", async () => {
    await shown({ admin: false });
    const searchBar = document
      .querySelector<HTMLInputElement>('[aria-label="Search skills"]')
      ?.closest('[data-slot="input-group"]')?.parentElement;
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
    const found = cards();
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
      inTabBar: searchBar?.querySelector('[role="tablist"]') !== null,
      found,
      none: document.body.textContent.includes(
        "No skill is called or described as “zebra”"
      ),
    }).toStrictEqual({ inTabBar: true, found: ["Plan a trip"], none: true });
  });

  it("shows every skill of a tab as a card, however many it has", async () => {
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
    expect(cards()).toStrictEqual([
      "Quote a tender",
      "Plan a trip",
      "Check hubspot deals",
      "Answer a complaint",
      "Close the books",
      "Draft a brief",
      "File a claim",
      "Greet a client",
      "Hire a person",
    ]);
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

  it("says when the proposed skills couldn't be read, beside the library, and opens the one a link asked for once they are", async () => {
    const key = "a".repeat(64);
    await shown({
      admin: false,
      requested: key,
      proposalRefusals: [1],
      proposed: [proposalOf(key, "monthly-report")],
    });
    const refused = {
      said: document.body.textContent.includes("Grasp can't be reached"),
      own: card("Quote a tender") !== undefined,
      opened: dialog(),
    };
    await press(buttons("Try again")[0]);

    expect({
      refused,
      again: buttons("Try again").length,
      opened: title(),
    }).toStrictEqual({
      refused: { said: true, own: true, opened: null },
      again: 0,
      opened: "Monthly report Skill",
    });
  });

  it("saves the exact SKILL.md including declared connections", async () => {
    const { saved, catalogReads } = await shown({
      admin: false,
      savedSkill: { name: "expenses", version: 1, description: "Receipts" },
    });
    await press(buttons("New skill")[0]);
    await inDialog("Edit as SKILL.md");
    const raw =
      "---\nname: expenses\ndescription: Receipts\nrequires:\n  connections: [slack]\n---\n<!-- keep -->";
    await enter("SKILL.md", raw);
    await inDialog("Save");
    expect(saved).toStrictEqual([raw]);
    expect(title()).toBe("Expenses Skill");
    expect(dialogText()).toContain("Needs Slack");
    await closeDialog();
    await press(card("Plan a trip"));
    await closeDialog();
    await press(card("Quote a tender"));
    expect(dialogText()).toContain("Needs Microsoft");
    expect(catalogReads()).toBe(1);
  });

  it("keeps every past request on Mine, even after removal, and lets an approved share be requested again", async () => {
    const { calls } = await shown({
      admin: false,
      existing: [
        { ...shareOf("quote-a-tender"), status: "approved" },
        { ...shareOf("quote-a-tender"), id: "older", status: "declined" },
        { ...shareOf("gone-now"), status: "approved", version: 2 },
      ],
    });
    await tab("Mine");
    const history = document.querySelector(
      'section[aria-label="Shares"]'
    )?.textContent;
    expect(history).toContain("gone-now");
    expect(history).toContain("Declined");
    expect(history).toContain(
      "Added to the company's skills, and since taken out of use."
    );
    await press(card("Quote a tender"));
    await more();
    await press(menuItem("Share with the company"));
    expect(changes(calls)).toStrictEqual(["share quote-a-tender@2"]);
  });

  it("keeps the library after a failed refresh and retries the overview", async () => {
    const { calls } = await shown({ admin: true, overviewRefusals: [2] });
    await press(card("Close the month"));
    await inDialog("Approve");
    await closeDialog();
    expect(cards()).toContain("Close the month");
    await press(buttons("Try again")[0]);
    expect(cards()).toContain("Plan a trip");
    expect(cards()).not.toContain("Close the month");
    expect(calls.filter((each) => each === "overview")).toHaveLength(3);
  });

  it("retries a failed read in place and on a later open", async () => {
    let reads = 0;
    await shown({
      admin: false,
      beforeRead: async () => {
        await Promise.resolve();
        reads += 1;
        if (reads < 3) {
          throw new Error("Offline");
        }
      },
    });
    await press(card("File expenses"));
    await inDialog("Try again");
    await closeDialog();
    await press(card("File expenses"));
    expect(dialogText()).toContain("File every receipt.");
    expect(reads).toBe(3);
  });

  it("keeps the last editor when an earlier read finishes later", async () => {
    const first = Promise.withResolvers<boolean>();
    await shown({
      admin: false,
      beforeRead: async (name) => {
        if (name === "quote-a-tender") {
          await first.promise;
        }
      },
    });
    await press(
      document.querySelector<HTMLElement>('[aria-label="More, Quote a tender"]')
    );
    await press(menuItem("Edit"));
    expect(field("Instructions").disabled).toBeTruthy();
    await closeDialog();
    await press(
      document.querySelector<HTMLElement>('[aria-label="More, Plan a trip"]')
    );
    await press(menuItem("Edit"));
    first.resolve(true);
    await settle();
    expect(field("Instructions").value).toBe("Book the train first.");
  });

  it("keeps the current version visible while a replacement is on its way", async () => {
    await shown({ admin: false, onItsWay: "version" });
    await press(card("File expenses"));
    expect(dialogText()).toContain("Version 1; a new version is on its way");
  });

  it("shows retirement in progress in place of a second retirement action", async () => {
    await shown({ admin: true, onItsWay: "retirement" });
    await press(card("File expenses"));
    expect(dialogText()).toContain("Version 1; being taken out of use");
    expect(buttons("Retire")).toHaveLength(0);
  });
});
