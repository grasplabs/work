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
  SkillTestCase,
  SkillTestResult,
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
  "---\nname: close-the-month\ndescription: Close it\nextra: keep\n---\nSteps.\n<!-- hidden instruction -->\n[policy](https://example.test/target)";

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
  savedSkill = own,
  existing = [],
  waiting = request,
  approveRefusal,
  company = ["file-expenses"],
  overviewRefusals = [],
  beforeRead,
  onItsWay = null,
  teams = [],
  team = [],
  teamSkills = [],
  from,
  proposed = [],
  more = [],
  partial = false,
  heldOverview,
  heldCompare,
  applyLost = false,
  heldTest = false,
}: {
  admin: boolean;
  /** Whether a test's usage leaves out a failed request's. */
  partial?: boolean;
  /** The read of the page, counting from 1, that answers only once released. */
  heldOverview?: number;
  /** The comparison, counting from 1, that answers only once released, with what it read when asked. */
  heldCompare?: number;
  /** Whether an apply writes, then its answer is lost. */
  applyLost?: boolean;
  /** Whether a test answers only once released (`releaseTest`). */
  heldTest?: boolean;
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
  /** Refuses approving with this, after core moved the share on. */
  approveRefusal?: string;
  /** The names of the company's live skills. */
  company?: string[];
  /** Which reads of the page core refuses, counting from 1. */
  overviewRefusals?: number[];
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
}) => {
  const calls: string[] = [];
  const saved: string[] = [];
  const tried: string[] = [];
  const owned = [own, other, ...more];
  const texts = { ...ownTexts };
  let catalogReads = 0;
  const shares: OwnSkillShare[] = [...existing];
  let requests = [waiting];
  let proposals = [...proposed];
  let overviews = 0;
  let compares = 0;
  /** The held read of the page, answered once released. */
  const held = Promise.withResolvers<boolean>();
  /** The held test, answered once released. */
  const testHeld = Promise.withResolvers<boolean>();
  /** Puts `skill` in place of the person's own skill of its name, with `text` when given. */
  const written = (skill: ListedSkill, text?: string) => {
    owned.splice(
      owned.findIndex((each) => each.name === skill.name),
      1,
      skill
    );
    if (text !== undefined) {
      texts[skill.name] = text;
    }
    return skill;
  };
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
      texts[skill.name] = accepted?.text ?? "";
      return skill;
    },
    dismissProposal: async (key: string) => {
      await Promise.resolve();
      calls.push(`dismiss ${key}`);
      proposals = proposals.filter((each) => each.key !== key);
    },
    compareProposal: async (key: string, name: string) => {
      await Promise.resolve();
      calls.push(`compare ${key} ${name}`);
      compares += 1;
      const version = owned.find((skill) => skill.name === name)?.version ?? 1;
      if (compares === heldCompare) {
        await held.promise;
      }
      return {
        key,
        name,
        version,
        before: (texts[name] ?? "").split("---\n")[2] ?? "",
        after: "Ask which week.\n",
      };
    },
    testProposal: async (
      key: string,
      name: string,
      version: number,
      cases: SkillTestCase[],
      apply: boolean
    ): Promise<SkillTestResult> => {
      await Promise.resolve();
      calls.push(
        `test ${key} ${name}@${version} ${cases.map(({ prompt }) => prompt).join(",")} ${apply ? "apply" : "only"}`
      );
      if (heldTest) {
        await testHeld.promise;
      }
      // A passing test whose skill changed since is written only over the version compared.
      const changed =
        owned.find((skill) => skill.name === name)?.version !== version;
      // An applied update keeps the skill's frontmatter, with the proposal's instructions.
      const [, frontmatter = ""] = (texts[name] ?? "").split("---\n");
      const applied =
        apply && !changed
          ? written(
              { name, version: version + 1, description: "Plan it" },
              `---\n${frontmatter}---\nAsk which week.\n`
            )
          : null;
      if (applied !== null) {
        proposals = proposals.filter((each) => each.key !== key);
        if (applyLost) {
          throw new Error("The connection dropped.");
        }
      }
      return {
        model: "anthropic/claude-sonnet-4-5",
        cases: cases.map((task, at) => ({
          ...task,
          before:
            at === 0
              ? { score: "missed", answer: "Week 44" }
              : { score: "matched", answer: task.expected },
          after: { score: "matched", answer: task.expected },
        })),
        usage: {
          calls: cases.length * 2,
          inputTokens: 1200,
          outputTokens: 60,
          cost: 0.02,
          partial,
        },
        passes: true,
        applied,
        unapplied: apply && changed ? "skills.changed" : null,
      };
    },
    restore: async (name: string, version: number, after: number) => {
      await Promise.resolve();
      calls.push(`restore ${name} ${version} over ${after}`);
      return written({ name, version: after + 1, description: "Plan it" });
    },
    overview: async (): Promise<SkillsOverview> => {
      await Promise.resolve();
      calls.push("overview");
      overviews += 1;
      if (overviewRefusals.includes(overviews)) {
        throw new Error("Out of reach.");
      }
      const ownNow = [...owned];
      if (overviews === heldOverview) {
        await held.promise;
      }
      return {
        own: ownNow,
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
      await beforeRead?.(name);
      return {
        name,
        // As it is now, whatever the page lists.
        version:
          scope === "own"
            ? (owned.find((skill) => skill.name === name)?.version ?? 1)
            : 1,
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
  return {
    calls,
    saved,
    tried,
    catalogReads: () => catalogReads,
    /** Writes the person's own `skill` elsewhere, as another tab would. */
    elsewhere: written,
    /** Lets the held read of the page answer, with what it read when asked. */
    release: async () => {
      await act(async () => {
        held.resolve(true);
        await Promise.resolve();
      });
      await settle();
    },
    /** Lets the held test answer. */
    releaseTest: async () => {
      await act(async () => {
        testHeld.resolve(true);
        await Promise.resolve();
      });
      await settle();
    },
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

/** Whether the test's Test and Apply if it passes may be pressed. */
const enabled = (): boolean[] =>
  ["Test", "Apply if it passes"].map(
    (label) =>
      buttons(label, dialog() ?? document)[0]?.hasAttribute("disabled") ===
      false
  );

/** Chooses the person's own skill `name` to test a proposal as an update of. */
const choose = async (name: string): Promise<void> => {
  const select = dialog()?.querySelector("select");
  await act(async () => {
    if (select) {
      select.value = name;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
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
      offered: ["Edit", "Restore version 1", "Share with the company"],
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
      offered: [
        "Edit",
        "Restore version 1",
        "Share with the company",
        "Share with Sales",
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

  it("tests a proposal as an update of a skill the person chooses, on their own tasks, then applies it and restores the version before", async () => {
    // The page's read after the apply answers only after the restore's.
    const { calls, release } = await shown({
      admin: false,
      proposed: [proposalOf("key-1", "weekly-report")],
      heldOverview: 2,
    });
    await press(card("Weekly report"));
    await more();
    await press(menuItem("Test as an update of a skill of yours"));
    await choose("plan-a-trip");
    const compared = dialogText();
    await enter("Task 1", "Which week?");
    await enter("Expected answer 1", "Week 45");
    await enter("Task 2", "Who gets it?");
    await enter("Expected answer 2", "The team");
    await enter("Task 3", " Which   week? ");
    await enter("Expected answer 3", "Week 45");
    const duplicate = enabled();
    await enter("Task 3", "In what format?");
    await enter("Expected answer 3", "PDF");
    const whole = enabled();
    await inDialog("Test");
    const tested = dialogText();
    await inDialog("Apply if it passes");
    const applied = dialogText();
    await inDialog("Restore version 1");
    const restored = dialogText().includes(
      "Restored: version 3 has the instructions of the version before the change."
    );
    await release();
    await inDialog("Done");
    await press(card("Plan a trip"));
    await more();
    const offered = menuItem("Restore version 2") !== undefined;
    expect({
      before: compared.includes("Now, version 1Book the train first."),
      after: compared.includes("With the changeAsk which week."),
      keeps: compared.includes(
        "Only the instructions change. The skill keeps its name, its description and what it needs."
      ),
      disclosed: compared.includes(
        "6 calls to your organization's default model, with no tools"
      ),
      duplicate,
      whole,
      tested: [
        tested.includes("It passed. Nothing was saved."),
        tested.includes("1 task matched only with the change."),
        tested.includes("0 tasks matched only without it."),
        tested.includes("Now: Missed · Week 44"),
        tested.includes(
          "6 calls to anthropic/claude-sonnet-4-5: 1,200 input and 60 output tokens, $0.02 at list prices."
        ),
      ],
      applied: applied.includes("It passed and was saved as version 2."),
      restored,
      // The page shows version 3, not the older read's version 2.
      offered,
      calls: changes(calls).filter((call) => !call.startsWith("compare")),
    }).toStrictEqual({
      before: true,
      after: true,
      keeps: true,
      disclosed: true,
      duplicate: [false, false],
      whole: [true, true],
      tested: [true, true, true, true, true],
      applied: true,
      restored: true,
      offered: true,
      calls: [
        "test key-1 plan-a-trip@1 Which week?,Who gets it?,In what format? only",
        "test key-1 plan-a-trip@1 Which week?,Who gets it?,In what format? apply",
        "restore plan-a-trip 1 over 2",
      ],
    });
  });

  it("says a test's usage is partial when a request failed", async () => {
    await shown({
      admin: false,
      proposed: [proposalOf("key-1", "weekly-report")],
      partial: true,
    });
    await press(card("Weekly report"));
    await more();
    await press(menuItem("Test as an update of a skill of yours"));
    await choose("plan-a-trip");
    await enter("Task 1", "Which week?");
    await enter("Expected answer 1", "Week 45");
    await enter("Task 2", "Who gets it?");
    await enter("Expected answer 2", "The team");
    await enter("Task 3", "In what format?");
    await enter("Expected answer 3", "PDF");
    await inDialog("Test");
    expect(dialogText()).toContain(
      "6 calls to anthropic/claude-sonnet-4-5: at least 1,200 input and 60 output tokens, $0.02 at list prices. Calls that failed may have used more, which isn't counted here."
    );
  });

  it("shows only the comparison of the skill chosen last, and restores the very version a test compared", async () => {
    // The first comparison answers only after a later one, with the
    // version it read before another tab saved the skill.
    const { calls, elsewhere, release } = await shown({
      admin: false,
      proposed: [proposalOf("key-1", "weekly-report")],
      heldCompare: 1,
    });
    await press(card("Weekly report"));
    await more();
    await press(menuItem("Test as an update of a skill of yours"));
    await choose("plan-a-trip");
    elsewhere({ name: "plan-a-trip", version: 2, description: "Plan it" });
    await choose("");
    await choose("plan-a-trip");
    await enter("Task 1", "Which week?");
    await enter("Expected answer 1", "Week 45");
    await enter("Task 2", "Who gets it?");
    await enter("Expected answer 2", "The team");
    await enter("Task 3", "In what format?");
    await enter("Expected answer 3", "PDF");
    await inDialog("Apply if it passes");
    await release();
    const offered = buttons("Restore version 2", dialog() ?? document).length;
    await inDialog("Restore version 2");
    expect({
      offered,
      older: dialogText().includes("Restore version 1"),
      calls: changes(calls).filter((call) => !call.startsWith("compare")),
    }).toStrictEqual({
      offered: 1,
      older: false,
      calls: [
        "test key-1 plan-a-trip@2 Which week?,Who gets it?,In what format? apply",
        "restore plan-a-trip 2 over 3",
      ],
    });
  });

  it("keeps what an apply wrote while the page is read again, and drops the proposal it settled at once", async () => {
    // The page's read after the apply answers only once released.
    const { calls, release } = await shown({
      admin: false,
      proposed: [proposalOf("key-1", "weekly-report")],
      heldOverview: 2,
    });
    await press(card("Weekly report"));
    await more();
    await press(menuItem("Test as an update of a skill of yours"));
    await choose("plan-a-trip");
    await enter("Task 1", "Which week?");
    await enter("Expected answer 1", "Week 45");
    await enter("Task 2", "Who gets it?");
    await enter("Expected answer 2", "The team");
    await enter("Task 3", "In what format?");
    await enter("Expected answer 3", "PDF");
    await inDialog("Apply if it passes");
    await inDialog("Done");
    const proposalShown = card("Weekly report") !== undefined;
    await press(card("Plan a trip"));
    await more();
    await press(menuItem("Share with the company"));
    // The older read answers last, and changes nothing.
    await release();
    await closeDialog();
    await press(card("Plan a trip"));
    await more();
    expect({
      proposalShown,
      restorable: menuItem("Restore version 1") !== undefined,
      calls: changes(calls).filter((call) => !call.startsWith("compare")),
    }).toStrictEqual({
      proposalShown: false,
      restorable: true,
      calls: [
        "test key-1 plan-a-trip@1 Which week?,Who gets it?,In what format? apply",
        "share plan-a-trip@2",
      ],
    });
  });

  it("reads the page again when an apply's answer is lost, as it may have written", async () => {
    const { calls } = await shown({
      admin: false,
      proposed: [proposalOf("key-1", "weekly-report")],
      applyLost: true,
    });
    await press(card("Weekly report"));
    await more();
    await press(menuItem("Test as an update of a skill of yours"));
    await choose("plan-a-trip");
    await enter("Task 1", "Which week?");
    await enter("Expected answer 1", "Week 45");
    await enter("Task 2", "Who gets it?");
    await enter("Expected answer 2", "The team");
    await enter("Task 3", "In what format?");
    await enter("Expected answer 3", "PDF");
    await inDialog("Test");
    const passed = dialogText().includes("It passed. Nothing was saved.");
    const readsBefore = calls.filter((call) => call === "overview").length;
    await inDialog("Apply if it passes");
    const said = dialogText().includes("The connection dropped.");
    // The test's result no longer stands: the apply may have saved.
    const stale = dialogText().includes("Nothing was saved.");
    await closeDialog();
    await press(card("Plan a trip"));
    await more();
    expect({
      passed,
      said,
      stale,
      readAgain:
        calls.filter((call) => call === "overview").length - readsBefore,
      proposalShown: card("Weekly report") !== undefined,
      restorable: menuItem("Restore version 1") !== undefined,
    }).toStrictEqual({
      passed: true,
      said: true,
      stale: false,
      readAgain: 1,
      proposalShown: false,
      restorable: true,
    });
  });

  it("edits the skill as it is now after an apply's answer is lost and the page couldn't be read again, never the version opened before", async () => {
    // The page's read after the apply is refused.
    const { saved } = await shown({
      admin: false,
      proposed: [proposalOf("key-1", "weekly-report")],
      applyLost: true,
      overviewRefusals: [2],
    });
    // Version 1 is read, and kept.
    await press(card("Plan a trip"));
    await closeDialog();
    await press(card("Weekly report"));
    await more();
    await press(menuItem("Test as an update of a skill of yours"));
    await choose("plan-a-trip");
    await enter("Task 1", "Which week?");
    await enter("Expected answer 1", "Week 45");
    await enter("Task 2", "Who gets it?");
    await enter("Expected answer 2", "The team");
    await enter("Task 3", "In what format?");
    await enter("Expected answer 3", "PDF");
    await inDialog("Apply if it passes");
    await closeDialog();
    const unread = buttons("Try again").length;
    // Core can be reached again.
    await press(card("Plan a trip"));
    await more();
    await press(menuItem("Edit"));
    const editing = field("Instructions").value;
    await inDialog("Save");
    expect({ unread, editing, saved }).toStrictEqual({
      unread: 1,
      editing: "Ask which week.",
      saved: [
        "---\nname: plan-a-trip\ndescription: Plan it\n---\n\nAsk which week.\n",
      ],
    });
  });

  it("edits the skill as it is now when another tab saved it since it was opened, and lists its new version", async () => {
    const { elsewhere } = await shown({
      admin: false,
      proposed: [proposalOf("key-1", "weekly-report")],
    });
    // Version 1 is read, and kept.
    await press(card("Plan a trip"));
    await closeDialog();
    elsewhere(
      { name: "plan-a-trip", version: 2, description: "Plan it" },
      "---\nname: plan-a-trip\ndescription: Plan it\n---\nBook the plane first.\n"
    );
    // The comparison shows version 2 as it is now.
    await press(card("Weekly report"));
    await more();
    await press(menuItem("Test as an update of a skill of yours"));
    await choose("plan-a-trip");
    const compared = dialogText().includes("Book the plane first.");
    await closeDialog();
    await press(card("Plan a trip"));
    await more();
    await press(menuItem("Edit"));
    const editing = field("Instructions").value;
    await closeDialog();
    await press(card("Plan a trip"));
    expect({
      compared,
      editing,
      listed: dialogText().includes("Version 2"),
    }).toStrictEqual({
      compared: true,
      editing: "Book the plane first.",
      listed: true,
    });
  });

  it("changes nothing else and asks no test again while an apply is pending, closed dialog or not, until the page is read after its answer is lost", async () => {
    // The apply answers only once released, its answer lost; the page's
    // read after it answers only once released too.
    const { calls, release, releaseTest } = await shown({
      admin: false,
      proposed: [proposalOf("key-1", "weekly-report")],
      heldTest: true,
      applyLost: true,
      heldOverview: 2,
    });
    /** Whether the own skill Plan a trip may be edited from its dialog, which it then closes. */
    const editable = async (): Promise<boolean> => {
      await press(card("Plan a trip"));
      await more();
      const disabled = menuItem("Edit")?.getAttribute("aria-disabled");
      // Closes the menu, then the dialog.
      await more();
      await closeDialog();
      return disabled !== "true";
    };
    await press(card("Weekly report"));
    await more();
    await press(menuItem("Test as an update of a skill of yours"));
    await choose("plan-a-trip");
    await enter("Task 1", "Which week?");
    await enter("Expected answer 1", "Week 45");
    await enter("Task 2", "Who gets it?");
    await enter("Expected answer 2", "The team");
    await enter("Task 3", "In what format?");
    await enter("Expected answer 3", "PDF");
    await inDialog("Apply if it passes");
    const testing = dialogText().includes("Testing…");
    await closeDialog();
    const closed = dialog() === null;
    // Back to the proposal: it may not be tested again meanwhile.
    await press(card("Weekly report"));
    await more();
    const retest = menuItem(
      "Test as an update of a skill of yours"
    )?.getAttribute("aria-disabled");
    await more();
    await closeDialog();
    const whileTesting = await editable();
    await releaseTest();
    const whileReading = await editable();
    await release();
    expect({
      testing,
      closed,
      retest,
      whileTesting,
      whileReading,
      afterRead: await editable(),
      proposalShown: card("Weekly report") !== undefined,
      calls: changes(calls).filter((call) => !call.startsWith("compare")),
    }).toStrictEqual({
      testing: true,
      closed: true,
      retest: "true",
      whileTesting: false,
      whileReading: false,
      afterRead: true,
      proposalShown: false,
      calls: [
        "test key-1 plan-a-trip@1 Which week?,Who gets it?,In what format? apply",
      ],
    });
  });

  it("reads the page again when a passing test couldn't be applied because the skill changed", async () => {
    const { calls, elsewhere } = await shown({
      admin: false,
      proposed: [proposalOf("key-1", "weekly-report")],
    });
    await press(card("Weekly report"));
    await more();
    await press(menuItem("Test as an update of a skill of yours"));
    await choose("plan-a-trip");
    await enter("Task 1", "Which week?");
    await enter("Expected answer 1", "Week 45");
    await enter("Task 2", "Who gets it?");
    await enter("Expected answer 2", "The team");
    await enter("Task 3", "In what format?");
    await enter("Expected answer 3", "PDF");
    // Saved in another tab after it was compared.
    elsewhere({ name: "plan-a-trip", version: 2, description: "Plan it" });
    const readsBefore = calls.filter((call) => call === "overview").length;
    await inDialog("Apply if it passes");
    const said = dialogText().includes(
      "It passed, but nothing was saved. This skill changed since you opened it."
    );
    await inDialog("Back");
    await closeDialog();
    await press(card("Plan a trip"));
    await more();
    expect({
      said,
      readAgain:
        calls.filter((call) => call === "overview").length - readsBefore,
      restorable: menuItem("Restore version 1") !== undefined,
    }).toStrictEqual({ said: true, readAgain: 1, restorable: true });
  });

  it("shows and shares a skill only at the version the page lists, and reads the page again when it changed elsewhere", async () => {
    // The page lists Plan a trip at version 1; another tab saved version
    // 2 since. The page's read again answers only once released.
    const { calls, elsewhere, release } = await shown({
      admin: false,
      heldOverview: 2,
    });
    elsewhere(
      { name: "plan-a-trip", version: 2, description: "Plan it" },
      "---\nname: plan-a-trip\ndescription: Plan it\n---\nBook the plane first.\n"
    );
    await press(card("Plan a trip"));
    const meanwhile = dialogText();
    await more();
    const shareable = menuItem("Share with the company")?.getAttribute(
      "aria-disabled"
    );
    await press(menuItem("Share with the company"));
    // Closes the menu, which a disabled item leaves open.
    await more();
    await release();
    const after = dialogText();
    await more();
    await press(menuItem("Share with the company"));
    expect({
      changed: meanwhile.includes(
        "This skill changed since you opened it. Open it again and review the change."
      ),
      newerShownAsOlder: meanwhile.includes("Book the plane first."),
      shareable,
      shown: after.includes("Book the plane first."),
      calls: changes(calls),
      reads: calls.filter((call) => call === "read own plan-a-trip").length,
    }).toStrictEqual({
      changed: true,
      newerShownAsOlder: false,
      shareable: "true",
      shown: true,
      // Only the version shown is shared: the one it was read at.
      calls: ["share plan-a-trip@2"],
      // Its text was read once: kept as version 2's.
      reads: 1,
    });
  });

  it("offers a proposal named as one of the person's own skills to test as an update or to dismiss, never to add", async () => {
    const { calls } = await shown({
      admin: false,
      proposed: [proposalOf("key-3", "plan-a-trip")],
    });
    // The proposal's card comes first, before the skill of its name.
    await press(card("Plan a trip"));
    const foot = [
      ...(dialog()?.querySelectorAll('[data-slot="dialog-footer"] button') ??
        []),
    ].map((each) => each.textContent);
    await inDialog("Test as an update");
    const testing = dialogText().includes("Skill to update");
    await inDialog("Back");
    await inDialog("Dismiss");
    expect({ foot, testing, calls: changes(calls) }).toStrictEqual({
      foot: ["Dismiss", "Test as an update"],
      testing: true,
      calls: ["dismiss key-3"],
    });
  });

  it("restores the person's own skill to the version before its current one from its menu", async () => {
    const { calls } = await shown({ admin: false });
    await press(card("Quote a tender"));
    await more();
    await press(menuItem("Restore version 1"));
    expect(changes(calls)).toStrictEqual(["restore quote-a-tender 1 over 2"]);
  });

  it("shows an admin a share waiting with its exact text, what approving replaces and who asked, and approves it", async () => {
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
      asker: text.includes("Asked by Anna"),
      calls: changes(calls),
      gone: card("Close the month"),
    }).toStrictEqual({
      pill: "Pending",
      steps: true,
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
