// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ConnectorLayout } from "./layout.tsx";
import type { ConnectorLayoutProps } from "./layout.tsx";
import type { ConnectorTool, ConnectorToolChoice } from "./model.ts";

// "What Grasp may do", on an app's settings: one rule for the whole app
// from two cards, and one list of its services, each opening on its tools
// with their switches, its mode a menu at its end; an app of few tools
// lists them at once. The same section sets a connection's own choices
// and the admin's company-wide block list, a press's every tool in one
// change, shown at once and turned back where the host refuses it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Someone who asked for less motion: nothing waits on animations the test
// DOM can't run.
Reflect.set(window, "matchMedia", (query: string) => ({
  matches: query.includes("reduce"),
  media: query,
  onchange: null,
  addEventListener: () => {
    // Nothing changes during a test.
  },
  removeEventListener: () => {
    // Nothing to stop.
  },
  dispatchEvent: () => false,
}));

const tool = (
  id: string,
  name: string,
  group: string,
  kind: ConnectorTool["kind"],
  choice: ConnectorToolChoice,
  change: Partial<ConnectorTool> = {}
): ConnectorTool => ({ id, name, group, kind, choice, ...change });

/** Mail, Calendar and Files as a connection allows them: every read, and every change after asking. */
const workspace = (
  choices: Record<string, ConnectorToolChoice> = {},
  change: Record<string, Partial<ConnectorTool>> = {}
): ConnectorTool[] =>
  [
    tool("mail_list", "List messages", "Mail", "read", "read"),
    tool("mail_send", "Send email", "Mail", "write", "write"),
    tool("mail_draft", "Create draft", "Mail", "write", "write"),
    tool("cal_list", "List events", "Calendar", "read", "read"),
    tool("cal_create", "Create event", "Calendar", "write", "write"),
    tool("files_list", "List files", "Files", "read", "read"),
    tool("files_read", "Read file", "Files", "read", "read"),
  ].map((each) => ({
    ...each,
    choice: choices[each.id] ?? each.choice,
    ...change[each.id],
  }));

/** An app that reads its people for nothing, and whose search, at `choice`, costs money. */
const people = (choice: ConnectorToolChoice): ConnectorTool[] => [
  tool("people_list", "List people", "People", "read", "read"),
  tool("match_list", "Search matches", "People", "read", choice, {
    paid: true,
  }),
];

/** The tools as the block list has them: on unless blocked. */
const blockList = (blocked: readonly string[] = []): ConnectorTool[] =>
  workspace().map((each) => ({
    ...each,
    choice: "never",
    ...(blocked.includes(each.id) ? { unavailable: "blocked" as const } : {}),
  }));

let root: Root | undefined;

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** The settings view of an app with `tools`, as `props` set it. */
const shown = async (
  tools: readonly ConnectorTool[],
  props: Partial<ConnectorLayoutProps> = {}
): Promise<void> => {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <ConnectorLayout
          accountActions={() => null}
          details={{
            id: "workspace",
            name: "Workspace",
            description: "",
            tools,
            connection: {
              account: "sanne@acme.test",
              forWhom: "company",
              by: "Sanne",
              on: "Nov 14",
              state: "works",
            },
          }}
          editable
          view="settings"
          {...props}
        />
      </I18nProvider>
    );
    await Promise.resolve();
  });
  await settled();
};

/** Draws the page again with `tools`, as the host does once it has a change. */
const redrawn = async (
  tools: readonly ConnectorTool[],
  props: Partial<ConnectorLayoutProps> = {}
): Promise<void> => {
  act(() => {
    root?.unmount();
  });
  document.body.innerHTML = "";
  await shown(tools, props);
};

/** The line under the heading with an account connected and nothing to choose, as the host says whose choice it is. */
const lineFor = async (companyDecides: boolean) => {
  await redrawn(workspace(), {
    details: {
      id: "workspace",
      name: "Workspace",
      description: "",
      tools: workspace(),
      chosen: false,
      companyDecides,
      connection: {
        account: "office@acme.test",
        forWhom: "company",
        by: "Ada",
        on: "Nov 14",
        state: "works",
      },
    },
  });
  return document.querySelector('[data-slot="permissions-head"] p')
    ?.textContent;
};

/** What a reader hears of `element`: its text, leaving out what is hidden from them. */
const wordsOf = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) {
    hidden.remove();
  }
  return copy.textContent.trim();
};

/** The name a reader hears of a control: what labels it, in place of its text where anything does. */
const nameOf = (element: Element): string => {
  const labels = (element.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .flatMap((id) => {
      const label = id === "" ? null : document.querySelector(`[id="${id}"]`);
      return label === null ? [] : [wordsOf(label)];
    });
  return labels.length > 0
    ? labels.join(" ")
    : (element.getAttribute("aria-label") ?? wordsOf(element));
};

const press = async (element: Element | null | undefined): Promise<void> => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** Each posture card's name, and which one the tools stand at. */
const postures = (): string[] =>
  [
    ...document.querySelectorAll<HTMLInputElement>(
      '[data-slot="postures"] input[type="radio"]'
    ),
  ].map((each) => {
    const name =
      each
        .closest("label")
        ?.querySelector("span span:nth-child(2)")
        ?.textContent.trim() ?? "";
    return each.checked ? `${name} (on)` : name;
  });

/** Picks the posture named `name`, as a person does. */
const posture = async (name: string): Promise<void> => {
  await press(
    [
      ...document.querySelectorAll<HTMLInputElement>(
        '[data-slot="postures"] input[type="radio"]'
      ),
    ].find(
      (each) => each.closest("label")?.textContent.startsWith(name) === true
    )
  );
};

/** The press that opens the service named `name`. */
const rowOf = (name: string): HTMLElement | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[data-slot="connector-service"] button[aria-expanded]:not([aria-haspopup])'
    ),
  ].find((each) => wordsOf(each).startsWith(name));

/** Each service's row, as a reader hears it closed: its name, how many tools it has, and its mode, the menu's name where it has one. */
const services = (): string[] =>
  [...document.querySelectorAll('[data-slot="connector-service"]')].map(
    (each) => {
      const open = each.querySelector("button[aria-expanded]");
      const mode =
        each.querySelector('[aria-haspopup="menu"]') ??
        open?.nextElementSibling;
      return [open, mode]
        .flatMap((part) =>
          part === null || part === undefined ? [] : [nameOf(part)]
        )
        .join(", ");
    }
  );

/** Every tool listed, as a reader hears it. */
const toolRows = (): string[] =>
  [...document.querySelectorAll('[data-slot="connector-tool"]')].map((each) =>
    wordsOf(each)
  );

/** The words over each list of tools. */
const heads = (): string[] =>
  [...document.querySelectorAll("ul")]
    .filter((list) =>
      list.querySelector(':scope > [data-slot="connector-tool"]')
    )
    .map((list) => wordsOf(list.previousElementSibling ?? list));

/** The menu of the service named `service`, by the name a reader hears. */
const menuOf = (service: string): Element | undefined =>
  [...document.querySelectorAll('[aria-haspopup="menu"]')].find((each) =>
    nameOf(each).startsWith(`What Grasp may do: ${service} `)
  );

/** The modes the menu of `service` offers, as a person opens it, and the one it stands at. */
const modesOf = async (service: string): Promise<string[]> => {
  await press(menuOf(service));
  const modes = [...document.querySelectorAll('[role="menuitemradio"]')].map(
    (each) =>
      `${wordsOf(each)}${each.getAttribute("aria-checked") === "true" ? " (on)" : ""}`
  );
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await Promise.resolve();
  });
  await settled();
  return modes;
};

/** Sets `service` to `mode` from its menu. */
const mode = async (service: string, choice: string): Promise<void> => {
  await press(menuOf(service));
  await press(
    [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (each) => wordsOf(each) === choice
    )
  );
};

/** The switch of the tool named `name`. */
const switchOf = (name: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[aria-label="Allow ${name}"]`);

/** What the open tooltip says; undefined while none is. */
const opened = (): string | undefined =>
  document.querySelector('[role="tooltip"][data-open]')?.textContent;

/** Each tool's switch, by its name: on or off, and failed where it is. */
const switches = (): Record<string, string> =>
  Object.fromEntries(
    [
      ...document.querySelectorAll(
        '[data-slot="connector-tool"] [role="switch"][aria-label]'
      ),
    ].map((each): [string, string] => [
      (each.getAttribute("aria-label") ?? "").replace("Allow ", ""),
      [
        each.getAttribute("aria-checked") === "true" ? "on" : "off",
        ...(each.getAttribute("aria-invalid") === "true" ? ["failed"] : []),
      ].join(", "),
    ])
  );

describe("what Grasp may do with a connection", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("marks the rule the tools stand at, and says each service's mode at its row's end", async () => {
    await shown(workspace());

    expect({
      line: document.querySelector('[data-slot="permissions-head"] p')
        ?.textContent,
      postures: postures(),
      services: services(),
      files: await modesOf("Files"),
      mail: await modesOf("Mail"),
    }).toStrictEqual({
      line: "Reads run on their own; changes always ask in chat first.",
      postures: ["Read & ask (on)", "Read only"],
      services: [
        "Mail 3 tools, What Grasp may do: Mail Read & ask",
        "Calendar 2 tools, What Grasp may do: Calendar Read & ask",
        "Files 2 tools, What Grasp may do: Files Read only",
      ],
      // Files only reads: no Read & ask to pick.
      files: ["Read only (on)", "Off"],
      mail: ["Read & ask (on)", "Read only", "Off"],
    });
  });

  it("opens a service on its tools from its row, its menu apart from the press, those that read and those that change under a word each", async () => {
    await shown(workspace());
    const row = rowOf("Mail");
    const panel = () =>
      row
        ?.closest('[data-slot="connector-service"]')
        ?.querySelector('[data-slot="connector-tool"]')
        ?.closest("[hidden]");
    const closed = {
      expanded: row?.getAttribute("aria-expanded"),
      shows: panel() === null,
    };
    await press(row);

    expect({
      closed,
      open: {
        expanded: row?.getAttribute("aria-expanded"),
        shows: panel() === null,
      },
      menuInside: row?.querySelector("button") ?? null,
      heads: heads(),
      tools: toolRows(),
    }).toStrictEqual({
      closed: { expanded: "false", shows: false },
      open: { expanded: "true", shows: true },
      menuInside: null,
      heads: ["Reads", "Changes", "Reads", "Changes", "Reads"],
      tools: [
        "List messages",
        "Send email",
        "Create draft",
        "List events",
        "Create event",
        "List files",
        "Read file",
      ],
    });
  });

  it("lists the tools at once, with no service over them, where there are few or all are of one", async () => {
    await shown(workspace().slice(0, 5));
    const few = { services: services(), tools: toolRows(), heads: heads() };
    await redrawn(
      workspace().map((each) => ({ ...each, group: "Everything" }))
    );

    expect({
      few,
      one: { services: services(), switches: Object.keys(switches()).length },
    }).toStrictEqual({
      few: {
        services: [],
        tools: [
          "List messages",
          "List events",
          "Send email",
          "Create draft",
          "Create event",
        ],
        heads: ["Reads", "Changes"],
      },
      one: { services: [], switches: 7 },
    });
  });

  it("sets the whole app to a rule in one change, only the tools it changes", async () => {
    const sent: unknown[] = [];
    await shown(workspace(), {
      onToolsChange: (changes) => {
        sent.push(changes);
      },
    });
    await posture("Read only");

    expect(sent).toStrictEqual([
      [
        { id: "mail_send", choice: "never" },
        { id: "mail_draft", choice: "never" },
        { id: "cal_create", choice: "never" },
      ],
    ]);
  });

  it("counts the tools a service has off beside its mode, marks no rule, keeps every service in its place, and applies a rule again in a press", async () => {
    const sent: unknown[] = [];
    const onToolsChange: ConnectorLayoutProps["onToolsChange"] = (changes) => {
      sent.push(changes);
    };
    await shown(workspace({ mail_send: "never" }), { onToolsChange });
    const one = { postures: postures(), mail: services()[0] };
    await redrawn(workspace({ cal_create: "never", files_read: "never" }), {
      onToolsChange,
    });
    const reads = services().slice(1);
    await redrawn(
      workspace({
        mail_send: "never",
        mail_draft: "never",
        mail_list: "never",
      }),
      { onToolsChange }
    );
    const [three] = services();
    await posture("Read & ask");

    expect({ one, reads, three, sent }).toStrictEqual({
      one: {
        postures: ["Read & ask", "Read only"],
        mail: "Mail 3 tools, What Grasp may do: Mail Read & ask · 1 off",
      },
      reads: [
        // Its one change off: it reads only, and nothing is set apart.
        "Calendar 2 tools, What Grasp may do: Calendar Read only",
        "Files 2 tools, What Grasp may do: Files Read only · 1 off",
      ],
      three: "Mail 3 tools, What Grasp may do: Mail Off",
      sent: [
        [
          { id: "mail_list", choice: "read" },
          { id: "mail_send", choice: "write" },
          { id: "mail_draft", choice: "write" },
        ],
      ],
    });
  });

  it("marks neither rule and says Off on every service where nothing is allowed", async () => {
    await shown(workspace().map((each) => ({ ...each, choice: "never" })));

    expect({ postures: postures(), services: services() }).toStrictEqual({
      postures: ["Read & ask", "Read only"],
      services: [
        "Mail 3 tools, What Grasp may do: Mail Off",
        "Calendar 2 tools, What Grasp may do: Calendar Off",
        "Files 2 tools, What Grasp may do: Files Off",
      ],
    });
  });

  it("turns one service off from its menu, and one tool from its switch", async () => {
    const sent: unknown[] = [];
    await shown(workspace(), {
      onToolsChange: (changes) => {
        sent.push(changes);
      },
    });
    await mode("Calendar", "Off");
    await press(rowOf("Mail"));
    await press(switchOf("Create draft"));

    expect(sent).toStrictEqual([
      [
        { id: "cal_list", choice: "never" },
        { id: "cal_create", choice: "never" },
      ],
      [{ id: "mail_draft", choice: "never" }],
    ]);
  });

  it("offers no rule to pick for an app that only reads: there is one alone", async () => {
    await shown(workspace().filter((each) => each.kind === "read"));

    expect({
      postures: postures(),
      line: document.querySelector('[data-slot="permissions-head"] p')
        ?.textContent,
      switches: Object.keys(switches()).length,
    }).toStrictEqual({
      postures: [],
      line: "Reads run on their own.",
      switches: 4,
    });
  });

  it("shows whoever may not change it each service's mode and which tools are off, with nothing to press", async () => {
    await shown(workspace({ mail_send: "never" }), { editable: false });

    expect({
      postures: postures(),
      menus: document.querySelectorAll('[aria-haspopup="menu"]').length,
      switches: Object.keys(switches()).length,
      mail: services()[0],
      tools: toolRows().slice(0, 3),
    }).toStrictEqual({
      postures: [],
      menus: 0,
      switches: 0,
      mail: "Mail 3 tools, Read & ask · 1 off",
      tools: ["List messages", "Send emailOff", "Create draft"],
    });
  });

  it("locks a tool that can't be chosen, leaves it out of the mode, says why for a service of none that can, and says a choice it can't take now", async () => {
    const blocked = { unavailable: "blocked" as const };
    await shown(
      workspace(
        { mail_send: "never", cal_create: "read" },
        { mail_send: blocked, files_list: blocked, files_read: blocked }
      )
    );

    expect({
      services: services(),
      lock: document
        .querySelector('[aria-label="Blocked for your company"]')
        ?.closest('[data-slot="connector-tool"]')?.textContent,
      stale: toolRows().find((each) => each.startsWith("Create event")),
    }).toStrictEqual({
      services: [
        "Mail 3 tools, What Grasp may do: Mail Read & ask",
        "Calendar 2 tools, What Grasp may do: Calendar Read only",
        "Files 2 tools, Blocked for your company",
      ],
      lock: "Send email",
      stale:
        "Create eventThis tool now makes changes. Turn it on to allow changes after confirmation.",
    });
  });

  it("says what a tool does when its name is pressed, and why one is locked when its lock is", async () => {
    await shown(
      workspace(
        { mail_send: "never" },
        {
          mail_list: { description: "Lists the messages in a mailbox." },
          mail_send: { unavailable: "blocked" },
        }
      )
    );
    await press(rowOf("Mail"));
    await press(
      [
        ...document.querySelectorAll('[data-slot="connector-tool"] button'),
      ].find((each) => wordsOf(each) === "List messages")
    );
    const name = opened();
    await press(
      document.querySelector('[aria-label="Blocked for your company"]')
    );

    expect({ name, lock: opened() }).toStrictEqual({
      name: "Lists the messages in a mailbox.",
      lock: "Blocked for your company",
    });
  });

  it("keeps a read that costs money with what asks first: in no Read only, under a word of its own, and turned on as asked each time", async () => {
    const sent: unknown[] = [];
    const onToolsChange: ConnectorLayoutProps["onToolsChange"] = (changes) => {
      sent.push(changes);
    };
    await shown(people("never"), { onToolsChange });
    const off = { postures: postures(), heads: heads() };
    await press(switchOf("Search matches"));
    await redrawn(people("write"), { onToolsChange });
    const on = {
      line: document.querySelector('[data-slot="permissions-head"] p')
        ?.textContent,
      postures: postures(),
    };
    await posture("Read only");

    expect({ off, on, sent }).toStrictEqual({
      off: {
        postures: ["Read & ask", "Read only (on)"],
        heads: ["Reads", "Costs money"],
      },
      on: {
        line: "Reads run on their own; changes and anything that costs money always ask in chat first.",
        postures: ["Read & ask (on)", "Read only"],
      },
      sent: [
        [{ id: "match_list", choice: "write" }],
        [{ id: "match_list", choice: "never" }],
      ],
    });
  });

  it("shows a Read kept of a tool that costs money now as off, and says to turn it on to be asked each time", async () => {
    await shown([
      tool("match_list", "Search matches", "People", "read", "read", {
        paid: true,
      }),
    ]);

    expect({ tools: toolRows(), switches: switches() }).toStrictEqual({
      tools: [
        "Search matchesEach use of this tool now costs money. Turn it on to be asked each time.",
      ],
      switches: { "Search matches": "off" },
    });
  });

  it("shows a Write kept of a read that can't take one now as off, says so without a word of changes, and turns on as a Read", async () => {
    const sent: unknown[] = [];
    const tools = [
      tool("match_list", "Search matches", "People", "read", "write", {
        choices: ["never", "read"],
      }),
    ];
    await shown(tools, {
      onToolsChange: (changes) => {
        sent.push(changes);
      },
    });
    const own = { tools: toolRows(), switches: switches() };
    await press(switchOf("Search matches"));
    await redrawn(tools, { editable: false });

    expect({ own, sent, member: toolRows() }).toStrictEqual({
      own: {
        tools: [
          "Search matchesThis tool no longer needs to ask first. Turn it on to let it run on its own.",
        ],
        switches: { "Search matches": "off" },
      },
      sent: [[{ id: "match_list", choice: "read" }]],
      member: [
        "Search matchesThis tool no longer needs to ask first. Turn it on to let it run on its own.Off",
      ],
    });
  });

  it("says before it is connected what each service can do, with nothing to set", async () => {
    await shown(workspace(), {
      details: {
        id: "workspace",
        name: "Workspace",
        description: "",
        tools: workspace(),
      },
    });

    expect({
      line: document.querySelector('[data-slot="permissions-head"] p')
        ?.textContent,
      postures: postures(),
      services: services(),
      mail: toolRows().slice(0, 3),
      controls: Object.keys(switches()).length,
    }).toStrictEqual({
      line: "Connect an account to choose what Grasp may do.",
      postures: [],
      services: ["Mail 3 tools", "Calendar 2 tools", "Files 2 tools"],
      mail: ["List messages", "Send email", "Create draft"],
      controls: 0,
    });
  });

  it("asks nobody to connect an account where one is connected, and says the company decides only where the host does", async () => {
    expect({
      company: await lineFor(true),
      waiting: await lineFor(false),
    }).toStrictEqual({
      company: "Your company decides what Grasp may do with its account.",
      waiting: undefined,
    });
  });
});

describe("the company's block list", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("blocks every tool a rule or a service's mode changes in one change, and says the rule is the company's", async () => {
    const calls: unknown[] = [];
    await shown(blockList(), {
      onBlock: async (changes) => {
        calls.push(changes);
        await Promise.resolve();
      },
    });
    const before = {
      line: document.querySelector('[data-slot="permissions-head"] p')
        ?.textContent,
      postures: postures(),
    };
    await posture("Read only");
    await mode("Files", "Off");

    expect({ before, calls }).toStrictEqual({
      before: {
        line: "One rule for Workspace, applied across every connection in your company.",
        postures: ["Read & ask (on)", "Read only"],
      },
      calls: [
        [
          { id: "mail_send", blocked: true },
          { id: "mail_draft", blocked: true },
          { id: "cal_create", blocked: true },
        ],
        [
          { id: "files_list", blocked: true },
          { id: "files_read", blocked: true },
        ],
      ],
    });
  });

  it("keeps what an admin switched off as off and in sight, a tool or a whole service, and sends nothing until a press, then only the tool pressed", async () => {
    const blocked = ["mail_send", "files_list", "files_read"];
    const calls: unknown[] = [];
    await shown(blockList(blocked), {
      onBlock: async (changes) => {
        calls.push(changes);
        await Promise.resolve();
      },
    });
    await press(rowOf("Mail"));
    await press(rowOf("Files"));
    const admin = {
      postures: postures(),
      services: services(),
      switches: switches(),
      sent: [...calls],
    };
    await press(switchOf("Create draft"));
    const pressed = [...calls];
    // The same tools on a connection, which can't turn them back on.
    const chosen: unknown[] = [];
    await redrawn(
      workspace(
        {},
        Object.fromEntries(
          blocked.map((id) => [id, { unavailable: "blocked" as const }])
        )
      ),
      {
        onToolsChange: (changes) => {
          chosen.push(changes);
        },
      }
    );
    await press(rowOf("Mail"));
    const locked = [
      ...document.querySelectorAll('[data-slot="connector-tool"]'),
    ]
      .filter((each) =>
        each.querySelector('[aria-label="Blocked for your company"]')
      )
      .map((each) => wordsOf(each));

    expect({
      admin,
      pressed,
      connection: { locked, switches: Object.keys(switches()), sent: chosen },
    }).toStrictEqual({
      admin: {
        postures: ["Read & ask", "Read only"],
        services: [
          "Mail 3 tools, What Grasp may do: Mail Read & ask · 1 off",
          "Calendar 2 tools, What Grasp may do: Calendar Read & ask",
          "Files 2 tools, What Grasp may do: Files Off",
        ],
        switches: {
          "List messages": "on",
          "Send email": "off",
          "Create draft": "on",
          "List events": "on",
          "Create event": "on",
          "List files": "off",
          "Read file": "off",
        },
        sent: [],
      },
      pressed: [[{ id: "mail_draft", blocked: true }]],
      connection: {
        locked: ["Send email", "List files", "Read file"],
        switches: [
          "List messages",
          "Create draft",
          "List events",
          "Create event",
        ],
        sent: [],
      },
    });
  });

  it("lets a switched-off tool and a switched-off service through again, and blocks them again, each press only what it names", async () => {
    let blocked = ["mail_send", "files_list", "files_read"];
    const calls: { id: string; blocked: boolean }[][] = [];
    const props: Partial<ConnectorLayoutProps> = {
      onBlock: async (changes) => {
        calls.push([...changes]);
        const pressed = new Set(changes.map(({ id }) => id));
        blocked = [
          ...blocked.filter((id) => !pressed.has(id)),
          ...changes.flatMap((each) => (each.blocked ? [each.id] : [])),
        ];
        await Promise.resolve();
      },
    };
    /** The rows of Mail and Files once the host has read its list again. */
    const readAgain = async () => {
      await redrawn(blockList(blocked), props);
      const [mail, , files] = services();
      return { mail, files };
    };
    const before = await readAgain();
    await press(switchOf("Send email"));
    const toolOn = await readAgain();
    await press(switchOf("Send email"));
    const toolOff = await readAgain();
    await mode("Files", "Read only");
    const serviceOn = await readAgain();
    await mode("Files", "Off");
    const serviceOff = await readAgain();

    const off = {
      mail: "Mail 3 tools, What Grasp may do: Mail Read & ask · 1 off",
      files: "Files 2 tools, What Grasp may do: Files Off",
    };
    expect({
      before,
      toolOn,
      toolOff,
      serviceOn,
      serviceOff,
      calls,
    }).toStrictEqual({
      before: off,
      toolOn: {
        ...off,
        mail: "Mail 3 tools, What Grasp may do: Mail Read & ask",
      },
      toolOff: off,
      serviceOn: {
        ...off,
        files: "Files 2 tools, What Grasp may do: Files Read only",
      },
      serviceOff: off,
      calls: [
        [{ id: "mail_send", blocked: false }],
        [{ id: "mail_send", blocked: true }],
        [
          { id: "files_list", blocked: false },
          { id: "files_read", blocked: false },
        ],
        [
          { id: "files_list", blocked: true },
          { id: "files_read", blocked: true },
        ],
      ],
    });
  });

  it("shows a posture at once while it saves, never holds the section still, and sends a press made meanwhile after it", async () => {
    const calls: { id: string; blocked: boolean }[][] = [];
    const answers: PromiseWithResolvers<null>[] = [];
    await shown(blockList(), {
      onBlock: async (changes) => {
        calls.push([...changes]);
        const answer = Promise.withResolvers<null>();
        answers.push(answer);
        await answer.promise;
      },
    });
    await posture("Read only");
    const saving = {
      postures: postures(),
      busy: document
        .querySelector('[data-slot="permissions"]')
        ?.hasAttribute("aria-busy"),
      still: document
        .querySelector('[data-slot="postures"]')
        ?.hasAttribute("disabled"),
      sent: calls.length,
    };
    // Pressed while Read only saves: shown at once, sent once it is answered.
    await mode("Mail", "Off");
    const meanwhile = { mail: services()[0], sent: calls.length };
    await act(async () => {
      answers[0]?.reject(new Error("Refused"));
      await Promise.resolve();
    });
    await settled();
    // Read only refused, Mail's Off on its way: Off still shows.
    const refused = services();

    expect({
      saving,
      meanwhile,
      refused,
      calls: calls.map((changes) =>
        changes.map(({ id, blocked }) => `${id} ${blocked ? "off" : "on"}`)
      ),
    }).toStrictEqual({
      saving: {
        postures: ["Read & ask", "Read only (on)"],
        busy: false,
        still: false,
        sent: 1,
      },
      meanwhile: { mail: "Mail 3 tools, What Grasp may do: Mail Off", sent: 1 },
      refused: [
        "Mail 3 tools, What Grasp may do: Mail Off",
        "Calendar 2 tools, What Grasp may do: Calendar Read & ask",
        "Files 2 tools, What Grasp may do: Files Read only",
      ],
      calls: [
        ["mail_send off", "mail_draft off", "cal_create off"],
        // Every tool Off changes, and those Read only may yet have changed.
        ["mail_list off", "mail_send off", "mail_draft off"],
      ],
    });
  });

  it("leaves a blocked change out of a service's mode, and turns a tool's switch at once, back where refused", async () => {
    const refusal = Promise.withResolvers<null>();
    await shown(blockList(["cal_create"]), {
      onBlock: async () => {
        await refusal.promise;
      },
    });
    const [, calendar] = services();
    await press(switchOf("List files"));
    const pressed = switches()["List files"];
    await act(async () => {
      refusal.reject(new Error("Refused"));
      await Promise.resolve();
    });
    await settled();

    expect({
      calendar,
      pressed,
      refused: switches()["List files"],
    }).toStrictEqual({
      calendar: "Calendar 2 tools, What Grasp may do: Calendar Read only",
      pressed: "off",
      refused: "on",
    });
  });
});
