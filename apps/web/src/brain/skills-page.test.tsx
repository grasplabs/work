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
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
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
import { Editor } from "@tiptap/react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { markdownOf } from "../frame/document-editor/markdown.ts";
import { SkillsPage } from "./skills-page.tsx";
import type { SkillOpen } from "./skills-page.tsx";

// The skills page, against core's `skills` as the page reaches it over
// RPC, faked: every skill of the tab shown as a card, each a miniature of
// its skill's own instructions, never its YAML, what waits for the person
// first and then the skills in use, a draft with its state as a pill; a
// card opens its skill as the whole page, in the Artifact workspace, a
// document, with what the person may do: their own skill to write in
// place, to share and delete from its "…" and its details, and to try in
// the chat; a proposal to add or dismiss; a share to approve or decline
// and a shared skill to retire, for an admin. New skill writes one on the
// page (its title, when Grasp uses it, its instructions in the document
// editor); from an opportunity an admin drafts as a skill, the page opens
// with it. Back, Skills and Escape close it onto the library.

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

/** The page, with what is open kept as the route keeps it in the address. */
const Harness = ({
  from,
  onTryInChat,
}: {
  from: Opportunity | undefined;
  onTryInChat: (text: string) => void;
}) => {
  const [opened, setOpened] = useState<SkillOpen | undefined>(
    from === undefined ? undefined : { kind: "new" }
  );
  return (
    <SkillsPage
      onOpen={setOpened}
      onTryInChat={onTryInChat}
      opened={opened}
      opportunity={
        from === undefined
          ? undefined
          : Promise.resolve({ state: "ready", data: from })
      }
    />
  );
};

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
      <Harness
        from={from}
        onTryInChat={(text) => {
          tried.push(text);
        }}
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
        {/* The App shell's, which the workspace's bar holds the sidebar's button of. */}
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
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

/** The skill open in the Artifact workspace, or null while none is. */
const workspace = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-slot="artifact-workspace"]');

/** The open workspace's words, its details among them while they are open. */
const workspaceText = (): string => workspace()?.textContent ?? "";

/** Presses the open workspace's button `label`. */
const inWorkspace = async (label: string): Promise<void> => {
  const found = workspace();
  if (found === null) {
    throw new Error("No workspace");
  }
  await press(buttons(label, found)[0]);
};

/** Closes the open workspace with its Back button. */
const back = async (): Promise<void> => {
  await press(
    workspace()?.querySelector<HTMLElement>(
      'button[aria-label="Back to skills"]'
    ) ?? undefined
  );
};

/** Opens the "…" of the skill open in the workspace. */
const more = async (): Promise<void> => {
  await press(
    workspace()?.querySelector<HTMLElement>('[aria-label^="More, "]') ??
      undefined
  );
};

/** The menu item `label` of the open menu. */
const menuItem = (label: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (each) => each.textContent === label
  );

/** Opens or closes the workspace's details, its inspector, from its "…". */
const details = async (): Promise<void> => {
  if (menuItem("Details") === undefined) {
    await more();
  }
  await press(menuItem("Details"));
};

/** The details' words, while they are open. */
const detailsText = (): string =>
  workspace()?.querySelector('aside[aria-label="Details"]')?.textContent ?? "";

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

/** The open workspace's title: the skill's as people read it. */
const title = (): string | null | undefined =>
  workspace()?.getAttribute("aria-label");

/** The items of the open menu. */
const menuItems = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
    (each) => each.textContent
  );

/** The open alert dialog's answer whose text starts with `text`. */
const answer = (text: string): HTMLElement | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button'),
  ].find((each) => each.textContent.startsWith(text));

/** The open workspace's field labelled, or named, `label`. */
const field = (label: string): HTMLInputElement | HTMLTextAreaElement => {
  const named = [
    ...document.querySelectorAll<HTMLLabelElement>(
      '[data-slot="artifact-workspace"] label'
    ),
  ].find((each) => each.textContent.trim() === label);
  const found =
    document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[id="${named?.htmlFor ?? ""}"]`
    ) ??
    document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[data-slot="artifact-workspace"] :is(input, textarea)[aria-label="${label}"]`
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

/** The skill's instructions on the page: the document editor's own editor. */
const instructions = (): Editor => {
  const found: unknown = Reflect.get(
    workspace()?.querySelector(
      '[data-slot="document-editor-document"][aria-label="Instructions"]'
    ) ?? {},
    "editor"
  );
  if (!(found instanceof Editor)) {
    throw new TypeError("No instructions");
  }
  return found;
};

/** Writes `markdown` as the instructions, as a person writing them would. */
const write = async (markdown: string): Promise<void> => {
  await act(async () => {
    instructions().commands.setContent(markdown, { contentType: "markdown" });
    await Promise.resolve();
  });
  await settle();
};

/** The heading of the instructions shown, at `level`. */
const instructionsHeading = (level: number): string | undefined =>
  workspace()?.querySelector(
    `[data-slot="document-editor-document"] h${String(level)}`
  )?.textContent;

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

  it("shows every skill as a card with a miniature of its own instructions, never its YAML", async () => {
    const { calls } = await shown({ admin: false });
    const page = document.body.textContent;
    expect({
      cards: cards(),
      pills: cards().map(standing),
      miniature: page.includes("Ask for the deadline"),
      heading: page.includes("Quoting a tender"),
      company: page.includes("File every receipt."),
      yaml: page.includes("---") || page.includes("name: "),
      editor: document.querySelector("textarea"),
      reads: calls.filter((call) => call.startsWith("read ")).toSorted(),
    }).toStrictEqual({
      cards: ["File expenses", "Quote a tender", "Plan a trip"],
      pills: [undefined, undefined, undefined],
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

  it("opens the person's own skill as the whole page: its tool's mark and title in the tab, when Grasp uses it, its instructions as Markdown and what it needs", async () => {
    await shown({ admin: false });
    await press(card("Quote a tender"));
    const text = workspaceText();
    const bar = new Set(
      [...(workspace()?.querySelectorAll<HTMLElement>("button") ?? [])].map(
        (each) => each.textContent
      )
    );
    await more();
    const offered = menuItems();
    await details();
    expect({
      title: title(),
      badge: workspace()?.querySelector('[data-slot="badge"]')?.textContent,
      mark: workspace()
        ?.querySelector('[data-slot="brand-icon"]')
        ?.getAttribute("aria-hidden"),
      named: field("Skill name").value,
      heading: instructionsHeading(1),
      bold: workspace()?.querySelector("article strong")?.textContent,
      written: instructions().isEditable,
      description: field("When Grasp uses this").value,
      needs: text.includes("Needs Microsoft"),
      yaml: text.includes("---") || text.includes("requires:"),
      actions: ["Try in chat", "Check writing", "Export", "Share"].every(
        (label) => bar.has(label)
      ),
      quiet: ["Edit", "Preview", "Save"].filter((label) => bar.has(label)),
      offered,
      details: ["Only you", "Version 2, in use"].map((words) =>
        detailsText().includes(words)
      ),
      shelf: document
        .querySelector("[data-card-open]")
        ?.closest<HTMLElement>("[hidden]")?.hidden,
    }).toStrictEqual({
      title: "Quote a tender",
      badge: "v2",
      mark: "true",
      named: "Quote a tender",
      heading: "Quoting a tender",
      bold: "deadline",
      written: true,
      description: "When a tender comes in",
      needs: true,
      yaml: false,
      actions: true,
      quiet: [],
      offered: [
        "Import .docx / .md…",
        "Copy link",
        "Share with the company",
        "Delete skill",
        "Details",
      ],
      details: [true, true],
      shelf: true,
    });
  });

  it("closes the workspace onto the library with Back, Skills and Escape, its tab kept", async () => {
    await shown({ admin: false });
    await tab("Mine");
    await press(card("Plan a trip"));
    await back();
    const afterBack = workspace();
    await press(card("Plan a trip"));
    await press(buttons("Skills", workspace() ?? document)[0]);
    const afterClose = workspace();
    await press(card("Plan a trip"));
    await act(async () => {
      workspace()?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    await settle();
    expect({
      afterBack,
      afterClose,
      afterEscape: workspace(),
      tab: chosenTab()?.textContent,
    }).toStrictEqual({
      afterBack: null,
      afterClose: null,
      afterEscape: null,
      tab: "Mine",
    });
  });

  it("tries a skill in the chat: its name in the box, the skill left open beside it", async () => {
    const { tried } = await shown({ admin: false });
    await press(card("Plan a trip"));
    await inWorkspace("Try in chat");
    expect({ tried, open: title() }).toStrictEqual({
      tried: ["Use the Plan a trip skill: "],
      open: "Plan a trip",
    });
  });

  it("opens a company skill to read, without Edit, and lets an admin retire it from its details", async () => {
    const { calls } = await shown({ admin: true });
    await press(card("File expenses"));
    const text = workspaceText();
    const views = workspace()?.querySelector('[aria-label="View"]') ?? null;
    await details();
    const inUse = detailsText().includes("Version 1");
    await inWorkspace("Retire skill");
    await press(answer("Retire"));
    expect({
      heading: instructionsHeading(2),
      written: instructions().isEditable,
      read: text.includes("File every receipt."),
      inUse,
      views,
      edit: buttons("Edit", workspace() ?? document).length,
      calls: changes(calls),
    }).toStrictEqual({
      heading: "Filing",
      written: false,
      read: true,
      inUse: true,
      views: null,
      edit: 0,
      calls: ["retire file-expenses"],
    });
  });

  it("offers no Retire on a company skill to someone who isn't an admin", async () => {
    await shown({ admin: false });
    await press(card("File expenses"));
    await more();
    const offered = menuItems();
    await details();
    expect({
      offered,
      retire: buttons("Retire skill", workspace() ?? document),
    }).toStrictEqual({
      offered: ["Copy link", "Details"],
      retire: [],
    });
  });

  it("writes a new skill on the page as a document, saved as a SKILL.md, and opens it as saved", async () => {
    const { calls, saved } = await shown({ admin: false });
    await press(buttons("New skill")[0]);
    const opened = title();
    const before = buttons("Create skill")[0]?.hasAttribute("disabled");
    await enter("Skill name", "Wöchentlicher Report ");
    const typed = field("Skill name").value;
    const named = workspaceText().includes("Saved as wochentlicher-report");
    await enter("When Grasp uses this", "When the week: ends");
    await write("1. Collect\n2. Send");
    await inWorkspace("Create skill");
    expect({
      opened,
      before,
      typed,
      named,
      calls: changes(calls),
      saved,
      reading: title(),
    }).toStrictEqual({
      opened: "New skill",
      before: true,
      typed: "Wöchentlicher Report ",
      named: true,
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
      reading: "Quote a tender",
    });
  });

  it("cancels a new skill back onto the library", async () => {
    const { calls } = await shown({ admin: false });
    await press(buttons("New skill")[0]);
    await enter("Skill name", "a-skill");
    await inWorkspace("Cancel");
    expect({ open: workspace(), calls: changes(calls) }).toStrictEqual({
      open: null,
      calls: [],
    });
  });

  it("writes the person's own skill in place, and saves it keeping what the page doesn't show", async () => {
    const { saved } = await shown({ admin: false });
    await press(card("Quote a tender"));
    const fields = {
      name: field("Skill name").value,
      locked: field("Skill name").readOnly,
      description: field("When Grasp uses this").value,
      body: markdownOf(instructions()),
    };
    const unchanged = buttons("Save", workspace() ?? document).length;
    await enter("When Grasp uses this", "When a tender arrives");
    await inWorkspace("Save");
    expect({ fields, unchanged, saved }).toStrictEqual({
      fields: {
        name: "Quote a tender",
        locked: true,
        description: "When a tender comes in",
        body: "# Quoting a tender\n\n- Ask for the **deadline**\n- Check the margin",
      },
      unchanged: 0,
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

  it("discards what was written back to the skill as it is saved", async () => {
    const { calls } = await shown({ admin: false });
    await press(card("Quote a tender"));
    await enter("When Grasp uses this", "Something else");
    await inWorkspace("Discard changes");
    expect({
      open: title(),
      saved: field("When Grasp uses this").value,
      calls: changes(calls),
    }).toStrictEqual({
      open: "Quote a tender",
      saved: "When a tender comes in",
      calls: [],
    });
  });

  it("says why core refused a save, and keeps the editor", async () => {
    await shown({ admin: false, refusal: "That isn't a task or a skill." });
    await press(buttons("New skill")[0]);
    await enter("Skill name", "a-skill");
    await enter("When Grasp uses this", "Always");
    await inWorkspace("Create skill");
    expect({
      said: workspaceText().includes("That isn't a task or a skill."),
      kept: field("Skill name").value,
    }).toStrictEqual({ said: true, kept: "a-skill" });
  });

  it("shares the person's skill with the company and a team, and says where each share stands", async () => {
    const { calls } = await shown({ admin: false, teams: [sales] });
    await press(card("Quote a tender"));
    await more();
    const offered = menuItems();
    await press(menuItem("Share with the company"));
    await more();
    const again = menuItem("Waiting for an admin")?.getAttribute(
      "aria-disabled"
    );
    await press(menuItem("Share with Sales"));
    await details();
    const text = detailsText();
    expect({
      offered,
      again,
      calls: changes(calls),
      forCompany: text.includes("For everyone in the company"),
      forTeam: text.includes("For the team Sales"),
      states: [
        ...(workspace()?.querySelectorAll(
          'aside[aria-label="Details"] [data-slot="badge"]'
        ) ?? []),
      ].map((badge) => badge.textContent),
    }).toStrictEqual({
      offered: [
        "Import .docx / .md…",
        "Copy link",
        "Share with the company",
        "Share with Sales",
        "Delete skill",
        "Details",
      ],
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
    await details();
    const states = [
      ...(workspace()?.querySelectorAll(
        'aside[aria-label="Details"] [data-slot="badge"]'
      ) ?? []),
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
    await details();
    await inWorkspace("Share this version instead");
    expect({ states, calls: changes(calls) }).toStrictEqual({
      states: ["Added to the company's skills.", "Declined"],
      calls: ["share plan-a-trip@1"],
    });
  });

  it("deletes the person's skill from its details once they confirm, and closes it", async () => {
    const { calls } = await shown({ admin: false });
    await press(card("Plan a trip"));
    await details();
    await inWorkspace("Delete skill");
    await press(answer("Delete for good"));
    expect({
      calls: changes(calls),
      open: workspace(),
      listed: card("Plan a trip") !== undefined,
    }).toStrictEqual({
      calls: ["remove plan-a-trip"],
      open: null,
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
    const proposedTab = [
      ...document.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((each) => each.textContent.startsWith("Proposed"))?.textContent;
    const listed = cards();
    const pill = standing("Weekly report");
    await press(card("Weekly report"));
    const badge = workspace()?.querySelector(
      '[data-slot="badge"]'
    )?.textContent;
    const read = workspaceText();
    await details();
    const basis = detailsText();
    await inWorkspace("Add skill");
    const added = title();
    await back();
    await press(card("Monthly report"));
    await inWorkspace("Dismiss");
    expect({
      listed,
      pill,
      badge,
      proposedTab,
      basis: basis.includes(
        "From your last 2 runs of send-report, version 3, which all succeeded"
      ),
      text: read.includes("Ask which week."),
      added,
      open: workspace(),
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
      badge: "Proposed",
      proposedTab: "Proposed2",
      basis: true,
      text: true,
      added: "Weekly report",
      open: null,
      pillAfter: undefined,
      calls: ["accept key-1", "dismiss key-2"],
    });
  });

  it("shows an admin a share waiting with its exact text, what approving replaces and who asked, and approves it", async () => {
    const { calls } = await shown({ admin: true });
    const pill = standing("Close the month");
    await press(card("Close the month"));
    const badge = workspace()?.querySelector(
      '[data-slot="badge"]'
    )?.textContent;
    await details();
    const text = workspaceText();
    await inWorkspace("Approve");
    expect({
      pill,
      badge,
      steps: text.includes("Steps."),
      replaces: text.includes(
        "Approving it replaces Grasp's own skill close-the-month for everyone."
      ),
      asker: text.includes("Asked by Anna"),
      calls: changes(calls),
      open: workspace(),
      gone: card("Close the month"),
    }).toStrictEqual({
      pill: "Pending",
      badge: "Pending approval",
      steps: true,
      replaces: true,
      asker: true,
      calls: ["approve share-1"],
      open: null,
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
    await details();
    const text = detailsText();
    await back();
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
    await inWorkspace("Approve");
    const text = workspaceText();
    expect({
      said: text.includes("Out of reach."),
      gone: text.includes("This skill isn't in your library anymore."),
      calls: changes(calls),
    }).toStrictEqual({
      said: true,
      gone: true,
      calls: ["approve share-1"],
    });
  });

  it("opens the editor with the skill drafted for an opportunity, saved as the admin's own", async () => {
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
      name: field("Skill name").value,
      description: field("When Grasp uses this").value,
      body: markdownOf(instructions()),
    };
    await inWorkspace("Create skill");
    expect({ drafted, calls: changes(calls) }).toStrictEqual({
      drafted: {
        name: "Beantwoorden van klantvragen een per dag",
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
    const listed = cards();
    const pills = listed.map(standing);
    await press(card("Pitch a client"));
    await details();
    const text = workspaceText();
    await inWorkspace("Retire skill");
    await press(answer("Retire"));
    await back();
    await press(card("Check a contract"));
    await details();
    expect({
      listed,
      pills,
      note: text.includes("can't be opened here yet"),
      inUse: text.includes("Sales, version 3"),
      description: text.includes("Pitch"),
      retiring: detailsText().includes(
        "Legal, version 2; being taken out of use"
      ),
      retireOffered: buttons("Retire skill", workspace() ?? document).length,
      calls: calls.filter((call) => call !== "overview"),
    }).toStrictEqual({
      listed: ["Pitch a client", "Check a contract"],
      pills: [undefined, "Retiring"],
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
      found,
      none: document.body.textContent.includes(
        "No skill is called or described as “zebra”"
      ),
    }).toStrictEqual({ found: ["Plan a trip"], none: true });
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
});
