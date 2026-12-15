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
  saved?: (command: LabCommand) => void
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
      };
    }
    saved?.(command);
    return await Promise.resolve({ type: "done" as const });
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
  const found = named("input, select, textarea", name);
  if (!(
    found instanceof HTMLInputElement ||
    found instanceof HTMLSelectElement ||
    found instanceof HTMLTextAreaElement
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

const choose = async (select: unknown, value: string) => {
  if (!(select instanceof HTMLSelectElement)) {
    throw new TypeError("Not a select");
  }
  await act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

// What the page shows that `expected` lists, and what it shows that it shouldn't.
const missing = (shown: string, expected: string[]) =>
  expected.filter((words) => !shown.includes(words));
const present = (shown: string, unexpected: string[]) =>
  unexpected.filter((words) => shown.includes(words));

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

  it("reads many facts calmly: topics closed with a count, a search that opens what it finds, and every topic on request", async () => {
    const page = await openPersonas(
      `/research/personas?persona=${personaId}`,
      () => [revisionTwo, revisionOne]
    );
    expect({
      rows: topicRows(),
      // The weights are said once for the revision, not on every row.
      weights: page
        .main()
        .includes("3 surface (1×) · 3 operational (2×) · 3 hidden (3×)"),
    }).toStrictEqual({
      rows: {
        "Responsibilities · 3 facts": "false",
        "Workflow · 2 facts": "false",
        "Tools · 1 fact": "false",
        "Exceptions · 2 facts": "false",
        "Knowledge · 1 fact": "false",
      },
      weights: true,
    });
    await type(field("Search facts"), "REFUND");
    expect({
      found: page.main().includes("1 of 9 facts match"),
      rows: topicRows(),
    }).toStrictEqual({
      found: true,
      rows: { "Exceptions · 1 of 2 facts": "true" },
    });
    await type(field("Search facts"), "");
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

  it("names each fact's controls after it, and on a refused save opens and focuses what to fix and keeps what was typed", async () => {
    const saved: LabCommand[] = [];
    await openPersonas(
      `/research/personas?persona=${personaId}`,
      () => [revisionOne],
      (command) => {
        saved.push(command);
      }
    );
    await press("Edit persona");
    const labels = [
      ...scope().querySelectorAll(
        "[aria-label*='fact 1'], [aria-label*='fact 2'], [aria-label*='fact 3']"
      ),
    ].map((each) => each.getAttribute("aria-label"));
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toContain("Remove fact 3 without a topic");
    await choose(field("Topic for fact 1 without a topic"), "workflow");
    await type(field("Name"), "Ines Vos");
    // Every topic closed: the fact to fix is out of sight when Save is pressed.
    await press("Expand all topics");
    await press("Collapse all topics");
    await press("Save revision 2");
    const fix = field("Topic for fact 1 without a topic");
    expect({
      problem: scope().textContent.includes(
        "Choose a topic for every fact under “Needs a topic”."
      ),
      opened: button("Needs a topic · 2").getAttribute("aria-expanded"),
      focused: document.activeElement === fix,
      invalid: fix.getAttribute("aria-invalid"),
      name: field("Name").value,
      moved: field("Workflow fact 1").value,
      saved,
    }).toStrictEqual({
      problem: true,
      opened: "true",
      focused: true,
      invalid: "true",
      name: "Ines Vos",
      moved: "Closes the books on day five",
      saved: [],
    });
    // The rest filed at once, under one topic.
    await choose(field("Topic for all 2 facts without one"), "exceptions");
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

  it("clears the list's filters once a persona is created, so the new one shows", async () => {
    let personas = [revisionTwo];
    const page = await openPersonas(
      "/research/personas",
      () => personas,
      (command) => {
        if (command.action === "savePersona" && !("id" in command)) {
          personas = [
            ...personas,
            {
              ...command.persona,
              id: "7b1d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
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
