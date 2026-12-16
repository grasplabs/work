// @vitest-environment happy-dom
import type {
  LabCommand,
  LabResult,
  LabRow,
  PersonaVersion,
  RoleReview,
} from "@grasp-os/shared/interview-lab";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, FailedError, openAdmin, settle, until } from "../../test/app.tsx";
import { signInAgain } from "./manage.ts";

const persona: PersonaVersion = {
  id: "0f5a4a9e-7a4f-4e57-9d43-3c2f7f4c1a10",
  version: 1,
  createdAt: 50,
  archived: false,
  name: "Ines",
  title: "Controller",
  company: "Northwind",
  team: "Finance",
  kind: "own",
  background: "Runs the monthly close.",
  facts: ["Closes the books on day five"],
};

const row: LabRow = {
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
};

const review = (fit: RoleReview["adherence"]): RoleReview => ({
  adherence: fit,
  consistency: fit,
  volunteered: 1,
  prompted: 0,
  probed: 0,
  unclassified: 0,
  supported: 1,
  unsupported: 0,
  uncertain: 0,
});

// An interview of Ines's, invited at this address.
const played = (id: string, email: string, fit: RoleReview["adherence"]) => ({
  ...row,
  id,
  name: persona.name,
  email,
  delivery: "sent" as const,
  persona: { id: persona.id, version: 1, variant: "open" as const },
  personaName: persona.name,
  roleReview: review(fit),
});

// Answers Research's reads; `answer` answers the rest first.
const research =
  (
    {
      rows = [],
      personas = [persona],
    }: { rows?: LabRow[]; personas?: PersonaVersion[] },
    answer: (command: LabCommand) => LabResult | null = () => null
  ) =>
  (command: LabCommand): LabResult => {
    const answered = answer(command);
    if (answered !== null) {
      return answered;
    }
    if (command.action === "list") {
      return { type: "list", rows, before: null };
    }
    if (command.action === "research") {
      return {
        type: "research",
        personas,
        settings: {
          paused: false,
          publicRegistration: false,
          versions: [],
          retentionDays: 90,
          dailyLimit: 100,
        },
        benchmarks: [],
        versions: [
          {
            label: "Stephen v1",
            agentId: "agent_test",
            promptVersion: "prompt-1",
            model: "model-1",
            voice: "voice-1",
            conversationSettings: "settings-1",
            providerRecordingOff: true,
            providerRetentionDays: 30,
            createdAt: 1,
            createdBy: "researcher@grasp.test",
            archivedAt: null,
            archivedBy: null,
          },
        ],
        enrollmentConfigured: true,
        invitationSetup: {
          voice: true,
          audio: true,
          email: true,
          verification: true,
        },
      };
    }
    return { type: "done" };
  };

const openInterviews = async (
  manageInterview: (command: LabCommand) => LabResult,
  path = "/research/interviews"
) =>
  await openAdmin(path, {
    manageInterview,
    readInterviews: () => manageInterview({ action: "list" }),
  });

const sentOf = (calls: { data: unknown }[], action: LabCommand["action"]) =>
  calls.filter(
    ({ data }) =>
      typeof data === "object" &&
      data !== null &&
      Reflect.get(data, "action") === action
  ).length;

const emailsSent = (calls: { data: unknown }[]) => sentOf(calls, "email");

/** How often the page read the list of interviews. */
const listReads = (calls: { fn: string }[]) =>
  calls.filter(({ fn }) => fn === "readInterviews").length;

/** The connection dropped once the service had the request: no answer. */
const dropped = () => new TypeError("Network connection lost");

/** Each outcome alert of the open dialog, as text. */
const outcomes = () =>
  [...document.querySelectorAll('[role="dialog"] [data-slot="alert"]')].map(
    (alert) => alert.textContent
  );

// A button by its words, in the open dialog if there is one.
const press = async (words: string) => {
  const scope = document.querySelector('[role="dialog"]') ?? document;
  const button = [...scope.querySelectorAll("button")].find(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent.trim()) === words
  );
  if (!button) {
    throw new Error(`Missing button: ${words}`);
  }
  await act(() => {
    button.click();
  });
  await settle();
};

const type = async (selector: string, value: string) => {
  const element = document.querySelector(selector);
  if (
    !(element instanceof HTMLTextAreaElement) &&
    !(element instanceof HTMLInputElement)
  ) {
    throw new TypeError(`Missing ${selector}`);
  }
  await act(() => {
    Reflect.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      "value"
    )?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

// Chooses `value` in the dialog's searchable field labelled `label`.
const choose = async (label: string, value: string) => {
  const field = [
    ...document.querySelectorAll<HTMLInputElement>(
      '[role="dialog"] input[role="combobox"]'
    ),
  ].find((input) =>
    [...(input.labels ?? [])].some((each) => each.textContent.trim() === label)
  );
  const trigger = field
    ?.closest('[data-slot="combobox"]')
    ?.querySelector("button");
  if (!trigger) {
    throw new Error(`Missing field: ${label}`);
  }
  await act(() => {
    trigger.click();
  });
  const option = () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (each) => each.textContent.trim() === value
    );
  await until(() => option() !== undefined);
  await act(() => {
    option()?.click();
  });
  await settle();
};

/** The words of each button in the open dialog. */
const dialogButtons = () =>
  new Set(
    [...document.querySelectorAll('[role="dialog"] button')].map((button) =>
      button.textContent.trim()
    )
  );

const dialogText = () =>
  document.querySelector('[role="dialog"]')?.textContent ?? "";

describe("Inviting by email", () => {
  it("names a mistyped address before any of the batch goes out", async () => {
    const page = await openInterviews(research({}));
    await press("Invite by email");
    await type('textarea[name="emails"]', "a@acme.test, a.acme.test");
    await press("Send invitations");
    expect(dialogText()).toContain(
      "Check this address: a.acme.test. Nothing was sent."
    );
    expect(emailsSent(page.calls)).toBe(0);
  });

  it("hands a failed email to the list to resend, never sending it again itself", async () => {
    const failed = {
      ...row,
      id: "a1000000-0000-4000-8000-000000000001",
      name: "Dana",
      email: "d@acme.test",
      status: "invited" as const,
      delivery: "failed" as const,
    };
    const page = await openInterviews(
      research({ rows: [row, failed] }, (command) => {
        if (command.action !== "email") {
          return null;
        }
        const { variant } = command.invite.persona ?? {};
        if (variant === "reserved") {
          return { type: "error", message: "Interviews are paused." };
        }
        return {
          type: "delivery",
          sent: variant === "open" ? 1 : 0,
          failed: variant === "open" ? 1 : 0,
          unconfirmedAddresses: variant === "open" ? ["g@acme.test"] : [],
          failedAddresses: variant === "open" ? ["d@acme.test"] : [],
          cooldown: variant === "distracted" ? ["c@acme.test"] : [],
          limited: variant === "distracted" ? ["f@acme.test"] : [],
        };
      })
    );
    await press("Invite by email");
    // Spread over the variants in turn: a, d and g open, b and e reserved,
    // c and f distracted.
    await type(
      'textarea[name="emails"]',
      "a@acme.test b@acme.test c@acme.test d@acme.test e@acme.test f@acme.test g@acme.test"
    );
    await choose("Persona", "Ines · revision 1");
    await press("Send invitations");
    const shown = dialogText();
    expect(
      [
        "1 of 7 invitations sent",
        "1 email unconfirmed",
        "g@acme.test",
        "Check with each recipient before resending",
        "1 email failed",
        "2 not invited",
        "Interviews are paused. No interview was created.",
        "1 skipped, emailed recently",
        "emailed in the last 15 minutes",
        "1 skipped, daily limit reached",
        "resets at midnight UTC",
        "1 sent",
      ].filter((words) => !shown.includes(words))
    ).toStrictEqual([]);
    await press("Show in list");
    expect({
      open: document.querySelector('[role="dialog"]') !== null,
      emails: emailsSent(page.calls),
      failedShown: page.main().includes("Dana"),
      othersShown: page.main().includes("Maya"),
    }).toStrictEqual({
      open: false,
      emails: 3,
      failedShown: true,
      othersShown: false,
    });
  });

  it("says which addresses may have been invited when an answer is lost, and returns to the list read again without sending them twice", async () => {
    const page = await openInterviews(
      research({ rows: [row] }, (command) => {
        if (command.action !== "email") {
          return null;
        }
        const { variant } = command.invite.persona ?? {};
        if (variant === "reserved") {
          return { type: "error", message: "Interviews are paused." };
        }
        // The service had the distracted batch, then the Worker failed.
        if (variant === "distracted") {
          throw new FailedError();
        }
        return {
          type: "delivery",
          sent: command.emails.length,
          failed: 0,
          unconfirmedAddresses: [],
          failedAddresses: [],
          cooldown: [],
          limited: [],
        };
      })
    );
    await press("Invite by email");
    await type(
      'textarea[name="emails"]',
      "a@acme.test b@acme.test c@acme.test d@acme.test e@acme.test"
    );
    await choose("Persona", "Ines · revision 1");
    await press("Send invitations");
    const unconfirmed = outcomes().find((text) =>
      text.includes("1 address without a reply")
    );
    const refused = outcomes().find((text) => text.includes("2 not invited"));
    expect({
      title: dialogText().includes("2 of 5 invitations sent"),
      unconfirmed: [
        unconfirmed?.includes("c@acme.test"),
        unconfirmed?.includes("may have been invited"),
        unconfirmed?.includes("No interview was created"),
      ],
      refused: refused?.includes("No interview was created"),
      unreachable: dialogText().includes("Couldn’t reach"),
    }).toStrictEqual({
      title: true,
      unconfirmed: [true, true, false],
      refused: true,
      unreachable: false,
    });
    const read = listReads(page.calls);
    await press("Check the list");
    expect({
      open: document.querySelector('[role="dialog"]') !== null,
      readAgain: listReads(page.calls) > read,
      emails: emailsSent(page.calls),
    }).toStrictEqual({ open: false, readAgain: true, emails: 3 });
  });

  it("never offers to send again a batch whose every answer was lost", async () => {
    const page = await openInterviews(
      research({ personas: [], rows: [row] }, (command) => {
        if (command.action === "email") {
          throw dropped();
        }
        return null;
      })
    );
    await press("Invite by email");
    await type('textarea[name="emails"]', "a@acme.test, b@acme.test");
    await press("Send invitations");
    const buttons = dialogButtons();
    expect({
      title: dialogText().includes("Invitations not confirmed"),
      unconfirmed: outcomes().some(
        (text) =>
          text.includes("2 addresses without a reply") &&
          text.includes("a@acme.test") &&
          text.includes("b@acme.test")
      ),
      sendAgain: buttons.has("Send invitations"),
      back: buttons.has("Check the list"),
      emails: emailsSent(page.calls),
    }).toStrictEqual({
      title: true,
      unconfirmed: true,
      sendAgain: false,
      back: true,
      emails: 1,
    });
  });

  it("keeps the form to send again, saying to sign in, when Access refuses the batch", async () => {
    const page = await openInterviews(research({ rows: [row] }));
    await press("Invite by email");
    await type('textarea[name="emails"]', "a@acme.test");
    // The staff member's Access session ended: nothing reached the service.
    vi.stubGlobal(
      "fetch",
      async () =>
        await Promise.resolve(new Response("Forbidden", { status: 403 }))
    );
    await press("Send invitations");
    const buttons = dialogButtons();
    expect({
      signIn: dialogText().includes(signInAgain),
      unconfirmed: dialogText().includes("not confirmed"),
      sendAgain: buttons.has("Send invitations"),
      emails: emailsSent(page.calls),
    }).toStrictEqual({
      signIn: true,
      unconfirmed: false,
      sendAgain: true,
      emails: 0,
    });
  });

  it("offers only the participant's own work while there is no persona", async () => {
    const page = await openInterviews(research({ personas: [], rows: [row] }));
    expect(page.main()).not.toContain("All personas");
    await press("Invite by email");
    expect({
      personaField: document.querySelector(
        '[role="dialog"] input[role="combobox"][name="persona"], [role="dialog"] input[name="persona"]'
      ),
      note: dialogText().includes(
        "the participant describes their own work. To give them a role to play, add a persona first."
      ),
    }).toStrictEqual({ personaField: null, note: true });
  });
});

describe("Creating a personal link", () => {
  it("says the link may exist when its answer is lost, and finds it in the list read again without creating another", async () => {
    const lena = {
      ...row,
      id: "a1000000-0000-4000-8000-000000000004",
      name: "Lena",
      status: "invited" as const,
      completedAt: null,
      createdAt: 400,
    };
    let created = false;
    const page = await openInterviews(
      research({ rows: [row] }, (command) => {
        if (command.action === "create") {
          // The service made the link; its answer never arrived.
          created = true;
          throw dropped();
        }
        if (command.action === "list" && created) {
          return { type: "list", rows: [lena, row], before: null };
        }
        return null;
      })
    );
    await press("Personal link");
    await type('input[name="name"]', "Lena");
    await press("Create link");
    const buttons = dialogButtons();
    expect({
      title: dialogText().includes("Link not confirmed"),
      lookFor: dialogText().includes("Look for “Lena” at the top of the list"),
      unreachable: dialogText().includes("Couldn’t reach"),
      createAgain: buttons.has("Create link"),
    }).toStrictEqual({
      title: true,
      lookFor: true,
      unreachable: false,
      createAgain: false,
    });
    await press("Check the list");
    expect({
      open: document.querySelector('[role="dialog"]') !== null,
      found: page.main().includes("Lena"),
      creates: sentOf(page.calls, "create"),
    }).toStrictEqual({ open: false, found: true, creates: 1 });
  });
});

// One of each: an email that failed, one unconfirmed, one sent and
// underway, and one opened since though its email was unconfirmed.
const failed: LabRow = {
  ...row,
  id: "a1000000-0000-4000-8000-000000000011",
  name: "Fay",
  email: "fay@acme.test",
  status: "invited",
  completedAt: null,
  delivery: "failed",
};
const unsure: LabRow = {
  ...failed,
  id: "a1000000-0000-4000-8000-000000000012",
  name: "Uma",
  email: "uma@acme.test",
  delivery: "unconfirmed",
};
const underway: LabRow = {
  ...failed,
  id: "a1000000-0000-4000-8000-000000000013",
  name: "Sol",
  email: "sol@acme.test",
  status: "started",
  delivery: "sent",
  returning: true,
};
const arrived: LabRow = {
  ...unsure,
  id: "a1000000-0000-4000-8000-000000000014",
  name: "Ola",
  email: "ola@acme.test",
  status: "opened",
};
const everyone = research({ rows: [failed, unsure, underway, arrived] });
const names = (main: string) =>
  ["Fay", "Uma", "Sol", "Ola"].filter((name) => main.includes(name));
const follow = async (words: string) => {
  const link = [...document.querySelectorAll("main a")].find(
    (each) => each.textContent === words
  );
  if (!(link instanceof HTMLElement)) {
    throw new TypeError(`Missing link: ${words}`);
  }
  await act(() => {
    link.click();
  });
  await settle();
};
const emailOutcomes = () =>
  [
    ...document.querySelectorAll('dl[aria-label="Email invitations"] > div'),
  ].map((entry) => [...entry.children].map((part) => part.textContent));

const folded = () =>
  [...document.querySelectorAll('ul[aria-label="Filters on"] li')].map(
    (item) => item.textContent
  );

/**
 * The list's menu named `label`, by the name its button starts with: in
 * the Filter interviews dialog while it is open, else in the toolbar.
 */
const menu = (label: string) => {
  const scope = document.querySelector('[role="dialog"]') ?? document;
  const button = [
    ...scope.querySelectorAll("main button, [role=dialog] button"),
  ].find(
    (each) => each.getAttribute("aria-label")?.startsWith(`${label}: `) === true
  );
  if (!(button instanceof HTMLElement)) {
    throw new TypeError(`Missing menu: ${label}`);
  }
  return button;
};

/** Chooses `words` in the list's menu named `label`; the words it offered. */
const pickIn = async (label: string, words: string) => {
  const button = menu(label);
  await act(() => {
    button.click();
  });
  await until(() => document.querySelector('[role="menuitemradio"]') !== null);
  const options = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
  ];
  const offered = options.map((each) => each.textContent.trim());
  const option = options.find((each) => each.textContent.trim() === words);
  if (option === undefined) {
    throw new Error(`Missing ${words} among ${offered.join(", ")}`);
  }
  await act(() => {
    option.click();
  });
  await until(() => !option.isConnected);
  await settle();
  return offered;
};

/** The interviews listed, in their order, by the names they open by. */
const listed = () => [
  ...new Set(
    [...document.querySelectorAll('main a[aria-label^="Open "]')].map((link) =>
      link.getAttribute("aria-label")?.slice("Open ".length)
    )
  ),
];

/** The button that opens the narrow list's menus in a dialog. */
const toggle = () => {
  const button = [...document.querySelectorAll("main button")].find((each) =>
    each.textContent.trim().startsWith("Filters")
  );
  if (!(button instanceof HTMLElement)) {
    throw new TypeError("Missing the Filters button");
  }
  return button;
};

/** The Filters button's words: the count of filters on, if any. */
const filtersButton = () => toggle().textContent.trim();

/** The open dialog's name, by its title. */
const dialogName = () => {
  const named = document
    .querySelector('[role="dialog"]')
    ?.getAttribute("aria-labelledby");
  return named === null || named === undefined
    ? undefined
    : document.querySelector(`#${CSS.escape(named)}`)?.textContent;
};

/** The words of each button at the open dialog's foot. */
const footer = () =>
  [
    ...document.querySelectorAll(
      '[role="dialog"] [data-slot="dialog-footer"] button'
    ),
  ].map((button) => button.textContent.trim());

/** Each label in the open dialog, with the name of the control it labels. */
const dialogLabels = () =>
  [...document.querySelectorAll<HTMLLabelElement>('[role="dialog"] label')].map(
    (label) => [
      label.textContent.trim(),
      label.control?.getAttribute("aria-label"),
    ]
  );

/** How many controls on the whole page are named so, the dialog's too. */
const named = (pattern: RegExp) =>
  [...document.querySelectorAll("button, input")].filter((each) =>
    pattern.test(each.getAttribute("aria-label") ?? each.textContent.trim())
  ).length;

/** Presses `key` in the element with focus. */
const key = async (pressed: string) => {
  await act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: pressed,
        bubbles: true,
        cancelable: true,
      })
    );
  });
  await settle();
};

/** Each card's words on a phone, by line: its name, then its lead's lines. */
const cards = () =>
  [...document.querySelectorAll('main [data-slot="item"]')].map((card) => [
    card.querySelector('[data-slot="item-title"]')?.textContent,
    ...[
      ...(card.querySelector('[data-slot="item-description"] > span > span')
        ?.children ?? []),
    ].map((line) => line.textContent),
  ]);

/** An interview of `name`'s, invited at `createdAt`. */
const interview = (id: string, name: string, createdAt: number): LabRow => ({
  ...row,
  id,
  name,
  createdAt,
});

describe("The interview list", () => {
  it("finds unconfirmed mail without including invitations already opened", async () => {
    const pending: LabRow = {
      ...row,
      email: "maya@acme.test",
      status: "invited",
      completedAt: null,
      delivery: "unconfirmed",
    };
    const page = await openInterviews(
      research({
        rows: [
          pending,
          {
            ...pending,
            id: "a1000000-0000-4000-8000-000000000003",
            name: "Rosa",
            email: "rosa@acme.test",
            status: "opened",
          },
        ],
      })
    );
    expect(page.main()).toContain("Rosa");
    // Every stage in one menu, each with its count.
    const stages = await pickIn("Filter by stage", "Email unconfirmed · 1");
    expect({
      stages,
      chosen: menu("Filter by stage").getAttribute("aria-label"),
      shown: listed(),
      emails: emailsSent(page.calls),
    }).toStrictEqual({
      stages: [
        "All stages · 2",
        "Unopened · 1",
        "Opened · 1",
        "In progress · 0",
        "Completed · 0",
        "Revoked · 0",
        "Email unconfirmed · 1",
      ],
      chosen: "Filter by stage: Email unconfirmed · 1",
      shown: ["Maya"],
      emails: 0,
    });
  });

  it("tells interviews of one persona apart by address and gathers those played off script under a counted filter", async () => {
    await openInterviews(
      research({
        rows: [
          played(
            "a1000000-0000-4000-8000-000000000002",
            "x@acme.test",
            "consistent"
          ),
          played(
            "a1000000-0000-4000-8000-000000000003",
            "y@acme.test",
            "different"
          ),
          row,
        ],
      })
    );
    // On a phone the name leads alone, its address quietly under it, and
    // the persona isn't named twice; each link still opens by both.
    expect({ shown: listed(), cards: cards() }).toStrictEqual({
      shown: ["Ines x@acme.test", "Ines y@acme.test", "Maya"],
      cards: [
        [
          "Ines",
          "x@acme.test",
          "Completed",
          "No scoreParticipant rating 4 / 5Audio None kept",
          "Persona · Open · Stephen v1 · Invited 1 Jan 1970",
        ],
        [
          "Ines",
          "y@acme.test",
          "CompletedOff script",
          "No scoreParticipant rating 4 / 5Audio None kept",
          "Persona · Open · Stephen v1 · Invited 1 Jan 1970",
        ],
        [
          "Maya",
          "Completed",
          "No scoreParticipant rating 4 / 5Audio None kept",
          "Own work · Stephen v1 · Invited 1 Jan 1970",
        ],
      ],
    });
    // Narrow, the menus wait in a dialog behind one button that counts the
    // filters on: each on a row under its label, and on the page once,
    // there. They change the list behind it as they change, and its last
    // button returns to the list, counting what it shows.
    await press("Filters");
    const opened = {
      name: dialogName(),
      labels: dialogLabels(),
      footer: footer(),
      stages: named(/^Filter by stage: /u),
    };
    await pickIn("Filter by stage", "Off script · 1");
    expect({
      opened,
      footer: footer(),
      heard: document.querySelector('[role="dialog"] output')?.textContent,
      behind: listed(),
      clear: named(/^Clear all$/u),
    }).toStrictEqual({
      opened: {
        name: "Filter interviews",
        labels: [
          ["Stage", "Filter by stage: All stages · 3"],
          ["Sort", "Sort interviews: Newest"],
          ["Persona", "Filter by persona"],
          ["Version", "Filter by version"],
        ],
        footer: ["Clear all", "Show 3 interviews"],
        stages: 1,
      },
      footer: ["Clear all", "Show 1 interview"],
      heard: "1 interview matches",
      behind: ["Ines y@acme.test"],
      clear: 1,
    });
    await press("Show 1 interview");
    expect({
      dialog: document.querySelector('[role="dialog"]'),
      shown: listed(),
      filters: filtersButton(),
      folded: folded(),
      // The toolbar's menus are back, and only they.
      stage: menu("Filter by stage").getAttribute("aria-label"),
      stages: named(/^Filter by stage: /u),
      focus: document.activeElement === toggle(),
    }).toStrictEqual({
      dialog: null,
      shown: ["Ines y@acme.test"],
      filters: "Filters1",
      folded: ["Off script"],
      stage: "Filter by stage: Off script · 1",
      stages: 1,
      focus: true,
    });
  });

  it("opens the narrow list's filters and each menu in them by keyboard, and clears the search with the filters", async () => {
    await openInterviews(
      research({
        rows: [
          played(
            "a1000000-0000-4000-8000-000000000002",
            "x@acme.test",
            "different"
          ),
          row,
        ],
      })
    );
    await type('input[type="search"]', "x@acme");
    await press("Filters");
    await pickIn("Filter by stage", "Off script · 1");
    // The stage menu, from its button by key, and shut by Escape alone.
    const stage = menu("Filter by stage");
    stage.focus();
    await key("ArrowDown");
    const menuOpen = document.querySelector('[role="menuitemradio"]') !== null;
    await key("Escape");
    const afterMenu = {
      menu: document.querySelector('[role="menuitemradio"]'),
      dialog: dialogName(),
      focus: document.activeElement === stage,
    };
    // The persona list likewise, from its field.
    const personaFilter = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input[aria-label="Filter by persona"]'
    );
    if (!personaFilter) {
      throw new TypeError("Missing the persona filter");
    }
    personaFilter.focus();
    await key("ArrowDown");
    const personas = [...document.querySelectorAll('[role="option"]')].map(
      (option) => option.textContent.trim()
    );
    await key("Escape");
    const afterList = {
      list: document.querySelector('[role="option"]'),
      dialog: dialogName(),
    };
    // Both Clear all buttons reset the same search and menus.
    await press("Clear all");
    const cleared = footer();
    await key("Escape");
    expect({
      menuOpen,
      afterMenu,
      personas,
      afterList,
      cleared,
      dialog: document.querySelector('[role="dialog"]'),
      focus: document.activeElement === toggle(),
      search: document.querySelector<HTMLInputElement>('input[type="search"]')
        ?.value,
      shown: listed(),
    }).toStrictEqual({
      menuOpen: true,
      afterMenu: { menu: null, dialog: "Filter interviews", focus: true },
      personas: ["All personas", "Own work", "Ines"],
      afterList: { list: null, dialog: "Filter interviews" },
      cleared: ["Clear all", "Show 2 interviews"],
      dialog: null,
      focus: true,
      search: "",
      shown: ["Ines", "Maya"],
    });
  });

  it("links the overview's emails to check and interviews underway to just those, and Back returns to the overview", async () => {
    const page = await openInterviews(everyone, "/research");
    // Unconfirmed counts both; only the one still unopened needs a check.
    expect(emailOutcomes()).toStrictEqual([
      ["Sent", "1 of 4", "Accepted by the email service"],
      ["Unconfirmed", "2", "May still arrive", "Review 1 unconfirmed email"],
      ["Failed", "1", "Never sent", "Review 1 failed email"],
      ["Repeat invitations", "1 of 4", "To an address already invited"],
    ]);
    expect(page.main()).not.toContain("Filter All interviews");
    await follow("Review 1 unconfirmed email");
    expect({
      search: page.router.state.location.searchStr,
      shown: names(page.main()),
    }).toStrictEqual({
      search: "?stage=email-unconfirmed",
      shown: ["Uma"],
    });
    await act(() => {
      page.router.history.back();
    });
    await settle();
    expect(page.router.state.location.pathname).toBe("/research");
    await follow("Review 1 failed email");
    const toResend = names(page.main());
    await act(() => {
      page.router.history.back();
    });
    await settle();
    await follow("View 1 in progress");
    expect({ toResend, underway: names(page.main()) }).toStrictEqual({
      toResend: ["Fay"],
      underway: ["Sol"],
    });
  });

  it("keeps a linked stage in sight while the filters are folded, and drops it from the address once the list changes", async () => {
    const page = await openInterviews(
      everyone,
      "/research/interviews?stage=email-failed"
    );
    expect({
      shown: names(page.main()),
      folded: folded(),
    }).toStrictEqual({ shown: ["Fay"], folded: ["Email failed"] });
    // Opened and closed by Back, an interview leaves the list as it was.
    const open = document.querySelector('main a[aria-label="Open Fay"]');
    if (!(open instanceof HTMLElement)) {
      throw new TypeError("Missing Fay's interview");
    }
    await act(() => {
      open.click();
    });
    await settle();
    await act(() => {
      page.router.history.back();
    });
    await settle();
    expect(names(page.main())).toStrictEqual(["Fay"]);
    await press("Clear all");
    expect({
      search: page.router.state.location.searchStr,
      shown: names(page.main()),
      folded: folded(),
    }).toStrictEqual({
      search: "",
      shown: ["Fay", "Uma", "Sol", "Ola"],
      folded: [],
    });
    // Anything but a known stage code opens the whole list.
    const unknown = await openInterviews(
      everyone,
      "/research/interviews?stage=fay%40acme.test"
    );
    expect({
      shown: names(unknown.main()),
      folded: folded(),
    }).toStrictEqual({ shown: ["Fay", "Uma", "Sol", "Ola"], folded: [] });
  });

  it("sorts without counting the order as a filter, keeps it through Back, and shows a new invitation at the top", async () => {
    const bea = interview("a1000000-0000-4000-8000-000000000021", "Bea", 300);
    const ada = interview("a1000000-0000-4000-8000-000000000022", "ada", 100);
    const cy = interview("a1000000-0000-4000-8000-000000000023", "Cy", 200);
    const dee = interview("a1000000-0000-4000-8000-000000000024", "Dee", 400);
    let created = false;
    const page = await openInterviews(
      research({ rows: [ada, bea, cy] }, (command) => {
        if (command.action === "create") {
          created = true;
          return { type: "created", id: dee.id, url: "https://lab.test/i/x" };
        }
        if (command.action === "list" && created) {
          return { type: "list", rows: [ada, bea, cy, dee], before: null };
        }
        return null;
      })
    );
    const newestFirst = listed();
    await pickIn("Sort interviews", "Oldest");
    const oldestFirst = listed();
    await type('input[type="search"]', "unmatched");
    await press("Filters");
    const searchField = '[role="dialog"] input[type="search"]';
    expect({
      query: document.querySelector<HTMLInputElement>(searchField)?.value,
      message: document
        .querySelector('[role="dialog"]')
        ?.textContent.includes("No interviews match your search."),
      search: page.router.state.location.searchStr,
      actions: footer(),
    }).toStrictEqual({
      query: "unmatched",
      message: true,
      search: "",
      actions: ["Clear all", "Back to list"],
    });
    await type(searchField, "");
    await type(searchField, "Cy");
    expect(footer()).toStrictEqual(["Clear all", "Show 1 interview"]);
    await press("Clear all");
    await press("Show 3 interviews");
    expect(listed()).toStrictEqual(oldestFirst);
    await pickIn("Sort interviews", "Name A to Z");
    // Opened and closed by Back, an interview leaves the order as it was.
    const open = document.querySelector('main a[aria-label="Open Cy"]');
    if (!(open instanceof HTMLElement)) {
      throw new TypeError("Missing Cy's interview");
    }
    await act(() => {
      open.click();
    });
    await settle();
    await act(() => {
      page.router.history.back();
    });
    await settle();
    expect({
      newestFirst,
      oldestFirst,
      byName: listed(),
      sort: menu("Sort interviews").getAttribute("aria-label"),
      // Folded, the order shows apart from the filters, which it isn't.
      sortShown: page.main().includes("Sorted by name"),
      folded: folded(),
      filters: filtersButton(),
      clear: page.main().includes("Clear all"),
      count: page.main().includes("3 of 3 shown"),
    }).toStrictEqual({
      newestFirst: ["Bea", "Cy", "ada"],
      oldestFirst: ["ada", "Cy", "Bea"],
      byName: ["ada", "Bea", "Cy"],
      sort: "Sort interviews: Name A to Z",
      sortShown: true,
      folded: [],
      filters: "Filters",
      clear: false,
      count: true,
    });
    await press("Personal link");
    await type('input[name="name"]', "Dee");
    await press("Create link");
    await press("Done");
    expect({
      shown: listed(),
      sort: menu("Sort interviews").getAttribute("aria-label"),
    }).toStrictEqual({
      shown: ["Dee", "Bea", "Cy", "ada"],
      sort: "Sort interviews: Newest",
    });
  });
});
