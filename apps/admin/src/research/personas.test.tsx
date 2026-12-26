// @vitest-environment happy-dom
import type {
  LabCommand,
  LabResult,
  LabRow,
  PersonaVersion,
} from "@grasp-os/shared/interview-lab";
import { describe, expect, it } from "vite-plus/test";

import { act, openAdmin, settle } from "../../test/app.tsx";

const personaId = "0f5a4a9e-7a4f-4e57-9d43-3c2f7f4c1a10";
// The first revision: no topics yet, as personas were saved before them.
const revisionOne: PersonaVersion = {
  id: personaId,
  version: 1,
  createdAt: 50,
  archived: false,
  name: "Ines",
  title: "Controller",
  company: "Northwind",
  team: "Finance",
  kind: "own",
  background: "Runs the monthly close.",
  facts: [
    "Closes the books on day five",
    "Approves every refund",
    "Keeps the audit binder",
  ],
};
// The current revision: renamed, promoted, and its facts filed by topic.
const revisionTwo: PersonaVersion = {
  ...revisionOne,
  version: 2,
  createdAt: 60,
  name: "Ines Vos",
  title: "Head of finance",
  facts: [
    "Owns the close calendar",
    "Signs off journal entries",
    "Answers to the CFO",
    "Runs the close in five steps",
    "Reconciles the bank on day two",
    "Approves every refund",
    "Reverses a late invoice by hand",
    "Keeps a private list of vendor quirks",
    "Uses the ERP and one shared sheet",
  ],
  factGuides: [
    { topic: "responsibilities", depth: "surface" },
    { topic: "responsibilities", depth: "surface" },
    { topic: "responsibilities", depth: "operational" },
    { topic: "workflow", depth: "operational" },
    { topic: "workflow", depth: "operational" },
    { topic: "exceptions", depth: "hidden" },
    { topic: "exceptions", depth: "hidden" },
    { topic: "knowledge", depth: "hidden" },
    { topic: "tools", depth: "surface" },
  ],
};

// Another persona, unplayed, saved at `createdAt`.
const other = (
  id: string,
  name: string,
  createdAt: number
): PersonaVersion => ({ ...revisionOne, id, name, createdAt });

// One interview pinned to revision 1.
const pinnedRow: LabRow = {
  id: "94787f3f-5e86-421d-8755-175f6df5fd89",
  name: "Maya",
  team: "Finance",
  title: "",
  company: "Acme",
  locale: "en",
  kind: "own",
  version: "Stephen v1",
  retentionDays: 30,
  status: "completed",
  createdAt: 100,
  completedAt: 200,
  expiresAt: 300,
  durationMs: 60_000,
  rating: 4,
  facts: 1,
  corrections: 0,
  turns: 1,
  review: null,
  persona: { id: personaId, version: 1, variant: "open" },
  personaName: "Ines",
};

// The Research pages' reads answered from `personas`, a save or an archive
// handed to `saved`.
const openPersonas = async (
  path: string,
  personas: () => PersonaVersion[],
  saved?: (command: LabCommand) => LabResult | undefined
) => {
  const manageInterview = async (command: LabCommand): Promise<LabResult> => {
    if (command.action === "list") {
      return { type: "list", rows: [pinnedRow], before: null };
    }
    if (command.action === "research") {
      return {
        type: "research",
        personas: personas(),
        settings: {
          paused: false,
          publicRegistration: false,
          versions: [],
          retentionDays: 90,
          dailyLimit: 100,
        },
        benchmarks: [],
        versions: [],
        enrollmentConfigured: true,
        invitationSetup: {
          verification: true,
          audio: true,
          voice: true,
          email: true,
        },
      };
    }
    return await Promise.resolve(saved?.(command) ?? { type: "done" as const });
  };
  return await openAdmin(path, {
    manageInterview,
    readInterviews: async () => await manageInterview({ action: "list" }),
  });
};

// A control's accessible name: its label, or its words without what it keeps hidden.
const nameOf = (element: Element): string => {
  const label = element.getAttribute("aria-label");
  if (label !== null) {
    return label;
  }
  const labelledBy = element.getAttribute("aria-labelledby");
  const labels: Element[] = (labelledBy ?? "")
    .split(" ")
    .filter(Boolean)
    .flatMap((id) => document.querySelector(`#${CSS.escape(id)}`) ?? []);
  if (labels.length === 0 && element.id !== "") {
    labels.push(
      ...document.querySelectorAll(`label[for="${CSS.escape(element.id)}"]`)
    );
  }
  if (labels.length > 0) {
    return labels
      .map((each) => nameOf(each))
      .join(" ")
      .replace(/\s*\*$/u, "");
  }
  const copy = element.cloneNode(true);
  if (!(copy instanceof HTMLElement)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent.trim();
};

const scope = () =>
  document.querySelector('[role="dialog"], [role="alertdialog"]') ??
  document.body;

const named = (selector: string, name: string) =>
  [...scope().querySelectorAll(selector)].find(
    (element) => nameOf(element) === name
  );

const button = (name: string) => {
  const found = named("button", name);
  if (!(found instanceof HTMLButtonElement)) {
    throw new TypeError(`Missing button: ${name}`);
  }
  return found;
};

const field = (name: string) => {
  const found = named("input, textarea", name);
  if (!(
    found instanceof HTMLInputElement || found instanceof HTMLTextAreaElement
  )) {
    throw new TypeError(`Missing field: ${name}`);
  }
  return found;
};

const press = async (target: string | HTMLElement) => {
  const element = typeof target === "string" ? button(target) : target;
  await act(() => {
    element.click();
  });
  await settle();
};

// Types into a field as a person does, through React.
const type = async (element: unknown, value: string) => {
  if (!(
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  )) {
    throw new TypeError("Not a text field");
  }
  await act(() => {
    Reflect.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      "value"
    )?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

// Opens the control named `name` (a dropdown, or a combobox's list by its button) and picks `option`.
// A dropdown's name also says its choice ("Sort: Recent first").
const pick = async (name: string, option: string) => {
  const control = [...scope().querySelectorAll("button")].find(
    (each) => nameOf(each) === name || nameOf(each).startsWith(`${name}: `)
  );
  if (!(control instanceof HTMLButtonElement)) {
    throw new TypeError(`Missing control: ${name}`);
  }
  await press(control);
  const item = [
    ...document.querySelectorAll('[role="menuitemradio"], [role="option"]'),
  ].find((each) => each.textContent.trim() === option);
  if (!(item instanceof HTMLElement)) {
    throw new TypeError(`Missing choice: ${option}`);
  }
  await press(item);
};

// The items of the open menu, by their words.
const menuItems = () =>
  [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].map(
    (each) => each.textContent.trim()
  );

// Presses each item along `path` in the open menu, one that shows more first.
const choose = async (...path: string[]) => {
  for (const step of path) {
    const item = [
      ...document.querySelectorAll('[role="menu"] [role^="menuitem"]'),
    ].find((each) => each.textContent.trim().startsWith(step));
    if (!(item instanceof HTMLElement)) {
      throw new TypeError(`Missing menu item: ${step}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- each step shows the next
    await press(item);
  }
};

// Opens the menu of the control named `name` ("Options for Workflow fact 1",
// which also says its depth) and presses each item along `path`.
const menu = async (name: string, ...path: string[]) => {
  const control = [...scope().querySelectorAll("button")].find(
    (each) => nameOf(each) === name || nameOf(each).startsWith(`${name}: `)
  );
  if (!(control instanceof HTMLButtonElement)) {
    throw new TypeError(`Missing control: ${name}`);
  }
  await press(control);
  await choose(...path);
};

// The fact fields shown in the editor, by name, with their words.
const factFields = () =>
  Object.fromEntries(
    [...scope().querySelectorAll("textarea[aria-label]")].map((each) => [
      nameOf(each),
      each instanceof HTMLTextAreaElement ? each.value : "",
    ])
  );

// Presses Enter in the field with focus.
const enter = async () => {
  await act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      })
    );
  });
  await settle();
};

const escape = async () => {
  await act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })
    );
  });
  await settle();
};

// What the page shows that `expected` lists, and what it shows that it shouldn't.
const missing = (shown: string, expected: string[]) =>
  expected.filter((words) => !shown.includes(words));
const present = (shown: string, unexpected: string[]) =>
  unexpected.filter((words) => shown.includes(words));

// The editor's tab shown now.
const shownTab = () =>
  scope().querySelector('[role="tab"][aria-selected="true"]')?.textContent;

const heading = () => document.querySelector("main h1")?.textContent ?? "";

// The topics of the persona's facts as their rows name them, and whether each is open.
const topicRows = () =>
  Object.fromEntries(
    [...document.querySelectorAll("main button[aria-expanded]")]
      .filter((each) => each.closest("h3") !== null)
      .map((each) => [nameOf(each), each.getAttribute("aria-expanded")])
  );

describe("personas", () => {
  it("shows an earlier revision as interviews used it, read-only, with the current one a press away", async () => {
    const page = await openPersonas(
      `/research/personas?persona=${personaId}&revision=1`,
      () => [revisionTwo, revisionOne]
    );
    expect({
      heading: heading(),
      edit: named("button", "Edit persona"),
      archive: named("button", "Archive persona"),
    }).toStrictEqual({
      heading: "Ines",
      edit: undefined,
      archive: undefined,
    });
    expect({
      shown: missing(page.main(), [
        "Earlier revision: 1 of 2",
        "Controller · Northwind · Finance",
        "1 interview",
        "Keeps the audit binder",
      ]),
      current: present(page.main(), [
        "Head of finance",
        "Owns the close calendar",
      ]),
    }).toStrictEqual({ shown: [], current: [] });
    const current = named("a", "View current revision");
    if (!(current instanceof HTMLAnchorElement)) {
      throw new TypeError("Missing the way to the current revision");
    }
    await press(current);
    expect({
      heading: heading(),
      edit: named("button", "Edit persona") !== undefined,
      earlier: page.main().includes("Earlier revision"),
      profile: page.main().includes("Head of finance"),
    }).toStrictEqual({
      heading: "Ines Vos",
      edit: true,
      earlier: false,
      profile: true,
    });
    // Back to the first revision from the current one's history.
    const first = [...document.querySelectorAll("main a")].find((link) =>
      link.textContent.startsWith("Revision 1")
    );
    if (!(first instanceof HTMLAnchorElement)) {
      throw new TypeError("Missing revision 1 in the history");
    }
    await press(first);
    expect({
      heading: heading(),
      earlier: page.main().includes("Earlier revision: 1 of 2"),
    }).toStrictEqual({ heading: "Ines", earlier: true });
  });

  it("says a revision that isn't there is missing, never showing another in its place", async () => {
    const page = await openPersonas(
      `/research/personas?persona=${personaId}&revision=9`,
      () => [revisionTwo, revisionOne]
    );
    expect({
      said: missing(page.main(), [
        "Revision 9 not found",
        "Its latest is revision 2.",
      ]),
      facts: present(page.main(), [
        "Owns the close calendar",
        "Keeps the audit binder",
      ]),
      edit: named("button", "Edit persona") !== undefined,
      current: named("a", "View current revision") !== undefined,
    }).toStrictEqual({ said: [], facts: [], edit: false, current: true });

    const unknown = await openPersonas(
      "/research/personas?persona=5d9c3f3e-1d47-4c8e-9a0b-2f6f0e9b7c11&revision=1",
      () => [revisionTwo, revisionOne]
    );
    expect({
      heading: heading(),
      said: unknown.main().includes("Revision 1 not found"),
      back: named("a", "All personas") !== undefined,
    }).toStrictEqual({
      heading: "Persona not found",
      said: true,
      back: true,
    });
  });

  it("opens the editable current revision from a link without a revision, with the current one or with one that is no number", async () => {
    for (const search of ["", "&revision=2", "&revision=0", "&revision=two"]) {
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      const page = await openPersonas(
        `/research/personas?persona=${personaId}${search}`,
        () => [revisionTwo, revisionOne]
      );
      expect({
        search,
        heading: heading(),
        edit: named("button", "Edit persona") !== undefined,
        earlier: page.main().includes("Earlier revision"),
        facts: page.main().includes("Facts · 9"),
      }).toStrictEqual({
        search,
        heading: "Ines Vos",
        edit: true,
        earlier: false,
        facts: true,
      });
    }
  });

  it("reads many facts calmly: topics closed with a count, how depth counts on request, and every topic open on request", async () => {
    const page = await openPersonas(
      `/research/personas?persona=${personaId}`,
      () => [revisionTwo, revisionOne]
    );
    const scoring = button("Score weights by depth (1× to 3×)");
    expect({
      rows: topicRows(),
      scoring: scoring.getAttribute("aria-expanded"),
    }).toStrictEqual({
      rows: {
        "Responsibilities · 3 facts": "false",
        "Workflow · 2 facts": "false",
        "Tools · 1 fact": "false",
        "Exceptions · 2 facts": "false",
        "Knowledge · 1 fact": "false",
      },
      scoring: "false",
    });
    // How the facts spread over the depths, and what each counts, a press away.
    await press(scoring);
    expect({
      open: scoring.getAttribute("aria-expanded"),
      said: missing(page.main(), [
        "3 surface facts, each counted 1×",
        "3 operational facts, each counted 2×",
        "3 hidden facts, each counted 3×",
      ]),
    }).toStrictEqual({ open: "true", said: [] });
    await press("Expand all");
    // Open, each fact says its own depth.
    expect({
      open: Object.values(topicRows()),
      answers: [...document.querySelectorAll("main li")].find((each) =>
        each.textContent.startsWith("Answers to the CFO")
      )?.textContent,
    }).toStrictEqual({
      open: ["true", "true", "true", "true", "true"],
      answers: "Answers to the CFOOperational",
    });
    await press("Collapse all");
    expect(Object.values(topicRows())).not.toContain("true");
  });

  it("searches every fact, lets topics open and close meanwhile, and on clearing gives back the topics open before it", async () => {
    const page = await openPersonas(
      `/research/personas?persona=${personaId}`,
      () => [revisionTwo, revisionOne]
    );
    await press("Workflow · 2 facts");
    await type(field("Search facts"), "REFUND");
    expect({
      found: page.main().includes("1 of 9 facts matches"),
      rows: topicRows(),
    }).toStrictEqual({
      found: true,
      rows: { "Exceptions · 1 of 2 facts": "true" },
    });
    // Topics still open and close while searching, and the search spans all facts.
    await press("Exceptions · 1 of 2 facts");
    await type(field("Search facts"), "close");
    expect({
      found: page.main().includes("2 of 9 facts match"),
      rows: topicRows(),
    }).toStrictEqual({
      found: true,
      rows: {
        "Responsibilities · 1 of 3 facts": "true",
        "Workflow · 1 of 2 facts": "true",
      },
    });
    await press("Clear search");
    const browsing = {
      "Responsibilities · 3 facts": "false",
      "Workflow · 2 facts": "true",
      "Tools · 1 fact": "false",
      "Exceptions · 2 facts": "false",
      "Knowledge · 1 fact": "false",
    };
    expect({
      search: field("Search facts").value,
      rows: topicRows(),
    }).toStrictEqual({ search: "", rows: browsing });
    // A search that finds nothing says so and offers the way back.
    await type(field("Search facts"), "payroll");
    expect({
      said: page.main().includes("No facts match “payroll”."),
      rows: topicRows(),
    }).toStrictEqual({ said: true, rows: {} });
    await press("Show all facts");
    expect({
      search: field("Search facts").value,
      focused: document.activeElement === field("Search facts"),
      rows: topicRows(),
    }).toStrictEqual({ search: "", focused: true, rows: browsing });
  });

  it("finds a fact to edit among many, and saves every fact, ending a search that hides what to fix", async () => {
    const saved: LabCommand[] = [];
    await openPersonas(
      `/research/personas?persona=${personaId}`,
      () => [revisionTwo, revisionOne],
      (command) => {
        saved.push(command);
      }
    );
    await press("Edit persona");
    // Profile first; the facts a press away, every topic closed.
    expect({
      description: scope().textContent.includes(
        "Saves as revision 3. Existing interviews keep their original revision."
      ),
      tab: shownTab(),
      open: [...scope().querySelectorAll("h3 button[aria-expanded]")].map(
        (each) => each.getAttribute("aria-expanded")
      ),
    }).toStrictEqual({
      description: true,
      tab: "Profile",
      open: Array.from({ length: 9 }, () => "false"),
    });
    await press("Facts · 9");
    await type(field("Search facts"), "vendor");
    expect({
      tab: shownTab(),
      found: scope().textContent.includes("1 of 9 facts matches"),
      knowledge: field("Knowledge fact 1").value,
      others: named("textarea", "Workflow fact 1"),
    }).toStrictEqual({
      tab: "Facts · 9",
      found: true,
      knowledge: "Keeps a private list of vendor quirks",
      others: undefined,
    });
    // Escape clears the search, not the dialog and what was typed in it.
    await act(() => {
      field("Search facts").dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );
    });
    await settle();
    expect({
      dialog: scope() === document.body,
      search: field("Search facts").value,
      others: named("textarea", "Workflow fact 1") !== undefined,
    }).toStrictEqual({ dialog: false, search: "", others: true });
    await type(field("Search facts"), "vendor");
    // Edited past the words searched, the fact stays in view; one added while searching shows too.
    await type(field("Knowledge fact 1"), "x".repeat(501));
    await press("Add fact to Knowledge");
    // Focus is in the new fact, to type at once.
    const typing = document.activeElement === field("Knowledge fact 2");
    await type(field("Knowledge fact 2"), "Knows each supplier’s cut-off");
    // A new fact starts at its topic's depth; a press sets another.
    await pick("Options for Knowledge fact 2", "Operational · 2×");
    // A search that hides the fact to fix ends on Save, which opens and focuses it.
    await type(field("Search facts"), "ERP");
    await press("Save revision 3");
    const fix = field("Knowledge fact 1");
    expect({
      typing,
      problem: scope().textContent.includes(
        "Keep up to 30 facts, at most 500 characters each."
      ),
      search: field("Search facts").value,
      opened: button("Knowledge · 2").getAttribute("aria-expanded"),
      focused: document.activeElement === fix,
      saved,
    }).toStrictEqual({
      typing: true,
      problem: true,
      search: "",
      opened: "true",
      focused: true,
      saved: [],
    });
    await type(fix, "Keeps a private list of vendor quirks");
    await press("Save revision 3");
    expect(saved).toMatchObject([
      {
        action: "savePersona",
        persona: {
          facts: [...revisionTwo.facts, "Knows each supplier’s cut-off"],
          factGuides: [
            ...(revisionTwo.factGuides ?? []),
            { topic: "knowledge", depth: "operational" },
          ],
        },
      },
    ]);
  });

  it("names each fact's controls after it, and on a refused save shows the tab and topic, focuses what to fix and keeps what was typed", async () => {
    const saved: LabCommand[] = [];
    await openPersonas(
      `/research/personas?persona=${personaId}`,
      () => [revisionOne],
      (command) => {
        saved.push(command);
      }
    );
    await press("Edit persona");
    await press("Facts · 3");
    const labels = [
      ...scope().querySelectorAll(
        "[aria-label*='fact 1'], [aria-label*='fact 2'], [aria-label*='fact 3']"
      ),
    ].map((each) => each.getAttribute("aria-label"));
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toContain("Options for fact 3 without a topic");
    await pick("Topic for fact 1 without a topic", "Workflow");
    // Every topic closed: the fact to fix is out of sight when Save is pressed.
    await press("Expand all");
    await press("Collapse all");
    await press("Save revision 2");
    const fix = button("Topic for fact 1 without a topic");
    expect({
      problem: scope().textContent.includes(
        "Choose a topic for every fact under “Needs a topic”."
      ),
      opened: button("Needs a topic · 2").getAttribute("aria-expanded"),
      focused: document.activeElement === fix,
      invalid: fix.getAttribute("aria-invalid"),
      moved: field("Workflow fact 1").value,
      saved,
    }).toStrictEqual({
      problem: true,
      opened: "true",
      focused: true,
      invalid: "true",
      moved: "Closes the books on day five",
      saved: [],
    });
    // The rest filed at once, under one topic.
    await pick("Show the topics for all 2 facts without one", "Exceptions");
    // A profile field to fix shows the Profile tab, focused and marked; the facts stay as they were.
    await type(field("Name"), " ");
    await press("Save revision 2");
    expect({
      problem: scope().textContent.includes(
        "Enter a name (up to 80 characters)."
      ),
      tab: shownTab(),
      focused: document.activeElement === field("Name"),
      invalid: field("Name").getAttribute("aria-invalid"),
      filed: field("Exceptions fact 2").value,
      saved,
    }).toStrictEqual({
      problem: true,
      tab: "Profile",
      focused: true,
      invalid: "true",
      filed: "Keeps the audit binder",
      saved: [],
    });
    await type(field("Name"), "Ines Vos");
    await press("Save revision 2");
    expect(saved).toStrictEqual([
      {
        action: "savePersona",
        id: personaId,
        version: 1,
        persona: {
          name: "Ines Vos",
          title: "Controller",
          company: "Northwind",
          team: "Finance",
          kind: "own",
          background: "Runs the monthly close.",
          facts: revisionOne.facts,
          factGuides: [
            { topic: "workflow", depth: "operational" },
            { topic: "exceptions", depth: "hidden" },
            { topic: "exceptions", depth: "hidden" },
          ],
        },
      },
    ]);
  });

  it("lists the personas last played or saved first, the rest by name, and every one by name on request", async () => {
    await openPersonas("/research/personas", () => [
      revisionTwo,
      revisionOne,
      other("3b8f1c2d-0a4e-4f6b-9c7d-1e2f3a4b5c6d", "Bram", 10),
      other("4c9a2d3e-1b5f-4a7c-8d9e-2f3a4b5c6d7e", "Aart", 10),
      // Saved after Ines Vos was last played.
      other("5d0b3e4f-2c6a-4b8d-9e0f-3a4b5c6d7e8f", "Zoe", 150),
    ]);
    const names = ["Aart", "Bram", "Ines Vos", "Zoe"];
    const listed = () =>
      [...document.querySelectorAll("main a[href*='persona=']")].map((link) =>
        names.find((name) => link.textContent.includes(name))
      );
    const recent = listed();
    await pick("Sort", "Name A to Z");
    expect({ recent, byName: listed() }).toStrictEqual({
      recent: ["Zoe", "Ines Vos", "Aart", "Bram"],
      byName: names,
    });
  });

  it("edits each fact on one line beside one menu, moving and removing it with a way back, and keeps every draft", async () => {
    const saved: LabCommand[] = [];
    await openPersonas(
      `/research/personas?persona=${personaId}`,
      () => [revisionTwo, revisionOne],
      (command) => {
        saved.push(command);
      }
    );
    await press("Edit persona");
    await press("Facts · 9");
    await press("Responsibilities · 3");
    // Each fact: its words, and one button that says its depth.
    expect(
      [
        ...scope().querySelectorAll("[aria-label*='Responsibilities fact 1']"),
      ].map((each) => nameOf(each))
    ).toStrictEqual([
      "Responsibilities fact 1",
      "Options for Responsibilities fact 1: Surface · 1×",
    ]);
    // Move to topic shows the topics in the same menu, one level, on the
    // fact's own topic; Back returns to the options, and Escape closes it
    // with the fact where it was and focus on its button.
    await menu("Options for Responsibilities fact 3", "Move to topic");
    const topics = {
      menus: document.querySelectorAll('[role="menu"]').length,
      items: menuItems(),
      focused: document.activeElement?.getAttribute("aria-checked"),
      on: document.activeElement?.textContent.trim(),
    };
    await choose("Back");
    const options = {
      items: menuItems(),
      focused: document.activeElement?.textContent.trim(),
    };
    await escape();
    const cancelled = {
      topics,
      options,
      closed: menuItems(),
      kept: field("Responsibilities fact 3").value,
      focused:
        document.activeElement ===
        button("Options for Responsibilities fact 3: Operational · 2×"),
    };
    // Moved, a fact keeps its depth and shows in its new topic, with focus in it.
    await menu(
      "Options for Responsibilities fact 3",
      "Move to topic",
      "Exceptions"
    );
    expect({
      cancelled,
      moved: field("Exceptions fact 1").value,
      depth:
        named("button", "Options for Exceptions fact 1: Operational · 2×") !==
        undefined,
      opened: button("Exceptions · 3").getAttribute("aria-expanded"),
      focused: document.activeElement === field("Exceptions fact 1"),
    }).toStrictEqual({
      cancelled: {
        topics: {
          menus: 1,
          items: [
            "Back",
            "Responsibilities",
            "Workflow",
            "Tools",
            "Handoffs",
            "Exceptions",
            "Workarounds",
            "Knowledge",
            "Friction",
            "Improvements",
          ],
          focused: "true",
          on: "Responsibilities",
        },
        options: {
          items: [
            "Surface · 1×",
            "Operational · 2×",
            "Hidden · 3×",
            "Move to topic",
            "Remove fact",
          ],
          focused: "Move to topic",
        },
        closed: [],
        kept: "Answers to the CFO",
        focused: true,
      },
      moved: "Answers to the CFO",
      depth: true,
      opened: "true",
      focused: true,
    });
    // Removed, a fact leaves a way back in its place, with focus on it.
    await menu("Options for Responsibilities fact 1", "Remove fact");
    expect({
      left: factFields()["Responsibilities fact 1"],
      said: scope().textContent.includes("Removed “Owns the close calendar”"),
      focused: document.activeElement === button("Undo"),
      tab: shownTab(),
    }).toStrictEqual({
      left: "Signs off journal entries",
      said: true,
      focused: true,
      tab: "Facts · 8",
    });
    await menu("Options for Responsibilities fact 1", "Remove fact");
    await press("Undo");
    const restored = field("Responsibilities fact 1").value;
    await press("Undo");
    expect({
      restored,
      back: field("Responsibilities fact 1").value,
      focused: document.activeElement === field("Responsibilities fact 1"),
      undo: named("button", "Undo"),
    }).toStrictEqual({
      restored: "Signs off journal entries",
      back: "Owns the close calendar",
      focused: true,
      undo: undefined,
    });
    // Enter goes on to the next fact, and from a topic's last one opens a new fact.
    await enter();
    const onward = document.activeElement === field("Responsibilities fact 2");
    await enter();
    await type(field("Responsibilities fact 3"), "Chairs the close review");
    // Changed, the dialog keeps what was typed through Escape.
    await escape();
    const kept = {
      onward,
      open: scope() !== document.body,
      typed: field("Responsibilities fact 3").value,
    };
    await press("Save revision 3");
    expect({ kept, saved }).toMatchObject({
      kept: { onward: true, open: true, typed: "Chairs the close review" },
      saved: [
        {
          persona: {
            facts: [
              "Owns the close calendar",
              "Signs off journal entries",
              "Answers to the CFO",
              "Runs the close in five steps",
              "Reconciles the bank on day two",
              "Approves every refund",
              "Reverses a late invoice by hand",
              "Keeps a private list of vendor quirks",
              "Uses the ERP and one shared sheet",
              "Chairs the close review",
            ],
            factGuides: [
              { topic: "responsibilities", depth: "surface" },
              { topic: "responsibilities", depth: "surface" },
              { topic: "exceptions", depth: "operational" },
              ...(revisionTwo.factGuides ?? []).slice(3),
              { topic: "responsibilities", depth: "surface" },
            ],
          },
        },
      ],
    });
  });

  it("says when all 30 facts are used, and makes room again once one goes", async () => {
    const topics = ["workflow", "tools", "friction"] as const;
    const full: PersonaVersion = {
      ...revisionTwo,
      facts: Array.from(
        { length: 30 },
        (_, index) => `Fact number ${index + 1}`
      ),
      factGuides: Array.from({ length: 30 }, (_, index) => ({
        topic: topics[index % 3] ?? "workflow",
        depth: "surface" as const,
      })),
    };
    await openPersonas(`/research/personas?persona=${personaId}`, () => [
      full,
      revisionOne,
    ]);
    await press("Edit persona");
    await press("Facts · 30");
    await press("Tools · 10");
    const said = "All 30 facts used. Remove one to add another.";
    expect({
      said: scope().textContent.includes(said),
      add: button("Add fact to Tools").disabled,
    }).toStrictEqual({ said: true, add: true });
    await menu("Options for Tools fact 1", "Remove fact");
    expect({
      said: scope().textContent.includes(said),
      add: button("Add fact to Tools").disabled,
      undo: button("Undo").disabled,
    }).toStrictEqual({ said: false, add: false, undo: false });
    // Filled again, the removed fact can't come back over the limit.
    await press("Add fact to Tools");
    expect({
      said: scope().textContent.includes(said),
      undo: button("Undo").disabled,
    }).toStrictEqual({ said: true, undo: true });
  });

  it("saves a new persona under the same id again after a lost answer, and the next one under its own", async () => {
    const ids: string[] = [];
    await openPersonas(
      "/research/personas",
      () => [revisionTwo],
      (command) => {
        if (command.action === "savePersona") {
          ids.push(command.id);
        }
        if (ids.length === 1) {
          throw new TypeError("Failed to fetch");
        }
        return ids.length === 2
          ? { type: "error", message: "This persona was already created." }
          : undefined;
      }
    );
    const fill = async () => {
      await press("New persona");
      await type(field("Name"), "Mara");
      await type(field("Background"), "Plans the routes.");
      await press("Facts · 0");
      await press("Add fact to Responsibilities");
      await type(field("Responsibilities fact 1"), "Plans every route");
    };
    await fill();
    await press("Create persona");
    const said = document.body.textContent;
    await press("Create persona");
    const refused = document.body.textContent;
    await press("Cancel");
    await fill();
    await press("Create persona");
    const [first, again, next] = ids;
    expect({
      lost: said.includes("Couldn’t reach Interviews."),
      refused: refused.includes("This persona was already created."),
      saves: ids.length,
      same: again === first,
      new: next !== first,
    }).toStrictEqual({
      lost: true,
      refused: true,
      saves: 3,
      same: true,
      new: true,
    });
  });

  it("clears the list's filters once a persona is created, so the new one shows", async () => {
    let personas = [revisionTwo];
    const page = await openPersonas(
      "/research/personas",
      () => personas,
      (command) => {
        if (command.action === "savePersona" && command.version === undefined) {
          personas = [
            ...personas,
            {
              ...command.persona,
              id: command.id,
              version: 1,
              createdAt: 70,
              archived: false,
            },
          ];
        }
      }
    );
    await type(field("Search personas"), "Ines");
    await press("New persona");
    await type(field("Name"), "Mara");
    await type(field("Background"), "Plans the routes.");
    await press("Facts · 0");
    await press("Add fact to Responsibilities");
    await type(field("Responsibilities fact 1"), "Plans every route");
    await press("Create persona");
    expect({
      search: field("Search personas").value,
      listed: [...document.querySelectorAll("main a")].some(
        (link) => nameOf(link) === "Mara" || link.textContent.startsWith("Mara")
      ),
    }).toStrictEqual({ search: "", listed: true });
    expect(page.main()).toContain("2 personas");
  });
});
