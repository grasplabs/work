// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { AppTool, AppToolChoice } from "./model.ts";
import { AppPage } from "./page.tsx";
import type { AppPageProps } from "./page.tsx";

// "What Grasp may do", posture first, on an app's settings: one rule for
// the whole app from three cards, each service's state in plain words
// with a menu of its mode, and every tool one by one behind Fine-tune.
// The same section sets a connection's own choices and the admin's
// company-wide block list, a press's every tool in one change, shown at
// once and turned back where the host refuses it.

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
  kind: AppTool["kind"],
  choice: AppToolChoice,
  change: Partial<AppTool> = {}
): AppTool => ({ id, name, group, kind, choice, ...change });

/** Mail, Calendar and Files as a connection allows them: every read, and every change after asking. */
const workspace = (
  choices: Record<string, AppToolChoice> = {},
  change: Record<string, Partial<AppTool>> = {}
): AppTool[] =>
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
const people = (choice: AppToolChoice): AppTool[] => [
  tool("people_list", "List people", "People", "read", "read"),
  tool("match_list", "Search matches", "People", "read", choice, {
    paid: true,
  }),
];

/** The tools as the block list has them: on unless blocked. */
const blockList = (blocked: readonly string[] = []): AppTool[] =>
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
  tools: readonly AppTool[],
  props: Partial<AppPageProps> = {}
): Promise<void> => {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <AppPage
          app={{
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
  tools: readonly AppTool[],
  props: Partial<AppPageProps> = {}
): Promise<void> => {
  act(() => {
    root?.unmount();
  });
  document.body.innerHTML = "";
  await shown(tools, props);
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

/** Each service's line, as a reader hears it: its name, its state, and its menu's mode. */
const services = (): string[] =>
  [...document.querySelectorAll('[data-slot="app-service"]')].map((each) =>
    wordsOf(each)
  );

/** The modes the menu of `service` offers, as a person opens it, and the one it stands at. */
const modesOf = async (service: string): Promise<string[]> => {
  await press(
    document.querySelector(`[aria-label="What Grasp may do: ${service}"]`)
  );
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
  await press(
    document.querySelector(`[aria-label="What Grasp may do: ${service}"]`)
  );
  await press(
    [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (each) => wordsOf(each) === choice
    )
  );
};

/** The switch of the tool named `name`, under Fine-tune. */
const switchOf = (name: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[aria-label="Allow ${name}"]`);

/** What the open tooltip says; undefined while none is. */
const opened = (): string | undefined =>
  document.querySelector('[role="tooltip"][data-open]')?.textContent;

/** What the first tool's row under Fine-tune says. */
const firstTool = (): string =>
  wordsOf(
    document.querySelector('[data-slot="fine-tune"] [data-slot="app-tool"]') ??
      document.body
  );

/** Each tool's switch under Fine-tune, by its name: on or off, and saving or failed where it is. */
const switches = (): Record<string, string> =>
  Object.fromEntries(
    [
      ...document.querySelectorAll(
        '[data-slot="fine-tune"] [role="switch"][aria-label]'
      ),
    ].map((each): [string, string] => [
      (each.getAttribute("aria-label") ?? "").replace("Allow ", ""),
      [
        each.getAttribute("aria-checked") === "true" ? "on" : "off",
        ...(each.getAttribute("aria-invalid") === "true" ? ["failed"] : []),
      ].join(", "),
    ])
  );

describe("what Grasp may do with a connection, posture first", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("marks the posture the tools stand at, and says each service's state in plain words", async () => {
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
      postures: ["Read & ask (on)", "Read only", "Off"],
      services: [
        "MailReads on its own, asks before changesReads & asks",
        "CalendarReads on its own, asks before changesReads & asks",
        "FilesReads on its own, never changes anythingReads only",
      ],
      // Files only reads: no Reads & asks to pick.
      files: ["Reads only (on)", "Off"],
      mail: ["Reads & asks (on)", "Reads only", "Off"],
    });
  });

  it("sets the whole app to a posture in one change, only the tools it changes", async () => {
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

  it("names the tools a service is set apart from its mode by, marks no posture, and applies one again in a press", async () => {
    const sent: unknown[] = [];
    const onToolsChange: AppPageProps["onToolsChange"] = (changes) => {
      sent.push(changes);
    };
    await shown(workspace({ mail_send: "never" }), { onToolsChange });
    const one = { postures: postures(), mail: services()[0] };
    await redrawn(
      workspace({
        mail_send: "never",
        mail_draft: "never",
        mail_list: "never",
      }),
      { onToolsChange }
    );
    // Nothing of Mail allowed: the services Grasp may use come first.
    const three = services().find((each) => each.startsWith("Mail"));
    await posture("Read & ask");

    expect({ one, three, sent }).toStrictEqual({
      one: {
        postures: ["Read & ask", "Read only", "Off"],
        mail: "MailReads & asks · except Send emailReads & asks · 1 off",
      },
      three: "MailOffOff",
      sent: [
        [
          { id: "mail_list", choice: "read" },
          { id: "mail_send", choice: "write" },
          { id: "mail_draft", choice: "write" },
        ],
      ],
    });
  });

  it("counts the tools set apart where more than two are, and names two in a list", async () => {
    await shown(workspace({ mail_send: "never", mail_draft: "never" }, {}));
    const [two] = services();
    await redrawn(
      workspace({
        mail_list: "never",
        cal_list: "never",
        files_list: "never",
      }).map((each) => ({ ...each, group: "Everything" }))
    );

    expect({ two, three: services() }).toStrictEqual({
      // Its changes all off: it reads only, and nothing is set apart.
      two: "MailReads on its own, never changes anythingReads only",
      three: ["EverythingReads & asks · 3 offReads & asks · 3 off"],
    });
  });

  it("sets one service from its menu, and one tool from its switch under Fine-tune", async () => {
    const sent: unknown[] = [];
    await shown(workspace(), {
      onToolsChange: (changes) => {
        sent.push(changes);
      },
    });
    await mode("Calendar", "Off");
    const trigger = [...document.querySelectorAll("button")].find((each) =>
      wordsOf(each).startsWith("Fine-tune")
    );
    const words = trigger === undefined ? "" : wordsOf(trigger);
    await press(trigger);
    await press(switchOf("Create draft"));

    expect({ words, sent }).toStrictEqual({
      words: "Fine-tune 7 actions",
      sent: [
        [
          { id: "cal_list", choice: "never" },
          { id: "cal_create", choice: "never" },
        ],
        [{ id: "mail_draft", choice: "never" }],
      ],
    });
  });

  it("heads each service's reads and changes apart under Fine-tune, and shows each tool's id on ask", async () => {
    await shown(workspace());
    const panel = document.querySelector('[data-slot="fine-tune"]');
    const heads = [...(panel?.querySelectorAll("ul") ?? [])]
      .slice(0, 2)
      .map((list) => wordsOf(list.previousElementSibling ?? list));
    await press(
      [...document.querySelectorAll("button")].find(
        (each) => wordsOf(each) === "Developer IDs"
      )
    );

    expect({
      heads,
      ids: [...(panel?.querySelectorAll("code") ?? [])].map(
        (each) => each.textContent
      ),
    }).toStrictEqual({
      heads: ["Readsrun on their own", "Changesask in chat first"],
      ids: [
        "mail_list",
        "mail_send",
        "mail_draft",
        "cal_list",
        "cal_create",
        "files_list",
        "files_read",
      ],
    });
  });

  it("offers an app that only reads Read only and Off, Read only recommended", async () => {
    await shown(workspace().filter((each) => each.kind === "read"));

    expect(
      [...document.querySelectorAll('[data-slot="postures"] label')].map(
        (each) => wordsOf(each)
      )
    ).toStrictEqual([
      "Read onlyRecommendedGrasp can search and read, never send, create, or edit anything.",
      "OffGrasp can't use this account.",
    ]);
  });

  it("shows a member each service's state and each tool's choice, with nothing to change", async () => {
    await shown(workspace({ mail_send: "never" }), { editable: false });

    expect({
      postures: postures(),
      menus: document.querySelectorAll('[aria-label^="What Grasp may do:"]')
        .length,
      switches: Object.keys(switches()).length,
      mail: services()[0],
      tools: [
        ...document.querySelectorAll(
          '[data-slot="fine-tune"] [data-slot="app-tool"]'
        ),
      ]
        .slice(0, 2)
        .map((each) => wordsOf(each)),
    }).toStrictEqual({
      postures: [],
      menus: 0,
      switches: 0,
      mail: "MailReads & asks · except Send email",
      tools: ["List messagesRead", "Send emailNever"],
    });
  });

  it("locks a tool that can't be chosen, leaves it out of the state, and says a choice it can't take now", async () => {
    await shown(
      workspace(
        { mail_send: "never", cal_create: "read" },
        { mail_send: { unavailable: "blocked" } }
      )
    );

    expect({
      mail: services()[0],
      lock: document
        .querySelector(
          '[data-slot="fine-tune"] [aria-label="Blocked for your company"]'
        )
        ?.closest('[data-slot="app-tool"]')?.textContent,
      stale: [
        ...document.querySelectorAll(
          '[data-slot="fine-tune"] [data-slot="app-tool"]'
        ),
      ]
        .map((each) => wordsOf(each))
        .find((each) => each.startsWith("Create event")),
    }).toStrictEqual({
      mail: "MailReads on its own, asks before changesReads & asks",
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
    await press(
      [
        ...document.querySelectorAll(
          '[data-slot="fine-tune"] [data-slot="app-tool"] button'
        ),
      ].find((each) => wordsOf(each) === "List messages")
    );
    const name = opened();
    await press(
      document.querySelector(
        '[data-slot="fine-tune"] [aria-label="Blocked for your company"]'
      )
    );

    expect({ name, lock: opened() }).toStrictEqual({
      name: "Lists the messages in a mailbox.",
      lock: "Blocked for your company",
    });
  });

  it("keeps a read that costs money with what asks first: in no Read only, apart under Fine-tune, and turned on as asked each time", async () => {
    const sent: unknown[] = [];
    const onToolsChange: AppPageProps["onToolsChange"] = (changes) => {
      sent.push(changes);
    };
    await shown(people("never"), { onToolsChange });
    const off = { postures: postures(), services: services() };
    const heads = [
      ...document.querySelectorAll('[data-slot="fine-tune"] ul'),
    ].map((list) => wordsOf(list.previousElementSibling ?? list));
    await press(switchOf("Search matches"));
    await redrawn(people("write"), { onToolsChange });
    const on = {
      line: document.querySelector('[data-slot="permissions-head"] p')
        ?.textContent,
      postures: postures(),
      services: services(),
    };
    await posture("Read only");

    expect({ off, heads, on, sent }).toStrictEqual({
      off: {
        postures: ["Read & ask", "Read only (on)", "Off"],
        services: ["PeopleReads on its own, never changes anythingReads only"],
      },
      heads: ["Readsrun on their own", "Costs moneyask in chat first"],
      on: {
        line: "Reads run on their own; changes and anything that costs money always ask in chat first.",
        postures: ["Read & ask (on)", "Read only", "Off"],
        services: [
          "PeopleReads on its own, asks before changes and anything that costs moneyReads & asks",
        ],
      },
      sent: [
        [{ id: "match_list", choice: "write" }],
        [{ id: "match_list", choice: "never" }],
      ],
    });
  });

  it("shows a Read kept of a tool that costs money now as off, says to turn it on to be asked each time, and offers no Read only where every tool does", async () => {
    await shown([
      tool("match_list", "Search matches", "People", "read", "read", {
        paid: true,
      }),
    ]);

    expect({
      row: firstTool(),
      switches: switches(),
      services: services(),
      postures: [
        ...document.querySelectorAll('[data-slot="postures"] label'),
      ].map((each) => wordsOf(each)),
    }).toStrictEqual({
      row: "Search matchesEach use of this tool now costs money. Turn it on to be asked each time.",
      switches: { "Search matches": "off" },
      // Its one tool is no group of its own.
      services: ["OtherOffOff"],
      postures: [
        "Read & askRecommendedGrasp asks in chat each time before it uses this.",
        "OffGrasp can't use this account.",
      ],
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
    const own = {
      row: firstTool(),
      switches: switches(),
      services: services(),
    };
    await press(switchOf("Search matches"));
    await redrawn(tools, { editable: false });

    expect({ own, sent, member: firstTool() }).toStrictEqual({
      own: {
        row: "Search matchesThis tool no longer needs to ask first. Turn it on to let it run on its own.",
        switches: { "Search matches": "off" },
        services: ["OtherOffOff"],
      },
      sent: [[{ id: "match_list", choice: "read" }]],
      member:
        "Search matchesThis tool no longer needs to ask first. Turn it on to let it run on its own.Never",
    });
  });

  it("says before it is connected what each service can do, with nothing to set", async () => {
    await shown(workspace(), {
      app: {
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
      controls: document.querySelectorAll(
        '[data-slot="fine-tune"] [role="switch"]'
      ).length,
    }).toStrictEqual({
      line: "Connect an account to choose what Grasp may do.",
      postures: [],
      services: [
        "Mail1 read · 2 change",
        "Calendar1 read · 1 change",
        "Files2 read · 0 change",
      ],
      controls: 0,
    });
  });
});

describe("the company's block list, posture first", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("blocks every tool a posture changes in one change, and says the rule is the company's", async () => {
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
      off: wordsOf(
        [...document.querySelectorAll('[data-slot="postures"] label')].at(-1) ??
          document.body
      ),
    };
    await posture("Read only");

    expect({ before, calls }).toStrictEqual({
      before: {
        line: "One rule for Workspace, applied across every connection in your company. Blocking a tool also clears what was chosen for it on each connection: after you unblock it, it stays off there until someone turns it on again.",
        postures: ["Read & ask (on)", "Read only", "Off"],
        off: "OffBlocked across every connection in your company.",
      },
      calls: [
        [
          { id: "mail_send", blocked: true },
          { id: "mail_draft", blocked: true },
          { id: "cal_create", blocked: true },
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
    await posture("Off");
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
    // Pressed while Off saves: shown at once, sent once Off is answered.
    await posture("Read only");
    const meanwhile = { postures: postures(), sent: calls.length };
    await act(async () => {
      answers[0]?.reject(new Error("Refused"));
      await Promise.resolve();
    });
    await settled();
    // Off refused, Read only on its way: Read only still shows.
    const refused = postures();

    expect({
      saving,
      meanwhile,
      refused,
      calls: calls.map((changes) =>
        changes.map(({ id, blocked }) => `${id} ${blocked ? "off" : "on"}`)
      ),
    }).toStrictEqual({
      saving: {
        postures: ["Read & ask", "Read only", "Off (on)"],
        busy: false,
        still: false,
        sent: 1,
      },
      meanwhile: { postures: ["Read & ask", "Read only (on)", "Off"], sent: 1 },
      refused: ["Read & ask", "Read only (on)", "Off"],
      calls: [
        [
          "mail_list off",
          "mail_send off",
          "mail_draft off",
          "cal_list off",
          "cal_create off",
          "files_list off",
          "files_read off",
        ],
        // Every tool Off may yet have changed, each as Read only wants it.
        [
          "mail_list on",
          "mail_send off",
          "mail_draft off",
          "cal_list on",
          "cal_create off",
          "files_list on",
          "files_read on",
        ],
      ],
    });
  });

  it("names a blocked tool among a service's exceptions, and turns a tool's switch at once, back where refused", async () => {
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
      calendar: "CalendarReads on its own, never changes anythingReads only",
      pressed: "off",
      refused: "on",
    });
  });
});
