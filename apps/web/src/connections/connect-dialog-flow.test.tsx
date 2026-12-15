// @vitest-environment happy-dom
import { canConnect } from "@grasp-os/shared/connect";
import type {
  CatalogTool,
  ComposioToolRule,
  ListedConnection,
  ToolkitKeyField,
} from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ConnectDialog } from "./connect-dialog.tsx";
import { IntegrationItem } from "./integration-item.tsx";
import { integrationsOf } from "./integrations.ts";
import type { Integration } from "./integrations.ts";
import { toolWords } from "./tool-choices.ts";

// The connect dialog against core's connections as the page reaches them
// over RPC, faked: what an admin chooses for each tool of a Composio
// toolkit is what connecting sends, a native provider says where its
// sign-in page is, a connector whose server takes a key sends the key
// typed, and an app that signs in with a login sends its fields.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Someone who asked for less motion: the dialog stands still, and the test
// reads it without waiting on animations the test DOM can't run.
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

const admin: Identity = {
  userId: "u1",
  email: "ada@example.com",
  name: "Ada",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T00:00:00.000Z",
};

const entry = (
  source: "native" | "composio" | "connector",
  id: string,
  name: string
) => ({
  source,
  id,
  name,
  categories: ["Productivity"],
  toolCount: 2,
  logo: null,
  description: null,
  group: "Other" as const,
  auth: "managed" as const,
  offered: true,
});

const [hubspot] = integrationsOf([entry("composio", "hubspot", "HubSpot")], []);

const tools: CatalogTool[] = [
  {
    name: "HUBSPOT_LIST_CONTACTS",
    description: null,
    inputs: [],
    readOnly: true,
  },
  {
    name: "HUBSPOT_CREATE_NOTE",
    description: null,
    inputs: [],
    readOnly: false,
  },
];

let root: Root | undefined;

/** Whether the dialog is open, as its host keeps it: open as each test starts. */
const dialog = {
  open: true,
  listeners: new Set<() => void>(),
  subscribe: (listener: () => void): (() => void) => {
    dialog.listeners.add(listener);
    return () => {
      dialog.listeners.delete(listener);
    };
  },
};

/** Closes or opens the dialog, as its host would. */
const setDialogOpen = async (open: boolean): Promise<void> => {
  await act(async () => {
    dialog.open = open;
    for (const listener of dialog.listeners) {
      listener();
    }
    await Promise.resolve();
  });
};

/** The dialog on `integration` for `who`, open while its host says so. */
const DialogUnderTest = ({
  integration,
  who,
}: {
  integration: Integration;
  who: Identity;
}) => {
  const open = useSyncExternalStore(dialog.subscribe, () => dialog.open);
  return (
    <ConnectDialog
      identity={who}
      integration={integration}
      onOpenChange={() => {
        // The test reads what was sent, not the dialog closing.
      }}
      open={open}
    />
  );
};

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

/**
 * The dialog open on `integration`, recording the tools connecting sends;
 * `more` of core's connections beside the toolkit's.
 */
const opened = async (
  integration: Integration | undefined,
  more: Record<string, unknown> = {},
  who: Identity = admin,
  /** The dialog itself, or the integration's row in a list, which opens it. */
  shown: "dialog" | "row" = "dialog"
): Promise<(string | ComposioToolRule)[][]> => {
  if (integration === undefined) {
    throw new Error("No integration");
  }
  dialog.open = true;
  const sent: (string | ComposioToolRule)[][] = [];
  const connections = {
    catalogTools: async (): Promise<CatalogTool[]> =>
      await Promise.resolve(tools),
    connectToolkit: async (request: {
      tools: (string | ComposioToolRule)[];
    }): Promise<{ url: string }> => {
      sent.push(request.tools);
      // Refused, so the browser stays here for the test to read.
      return await Promise.reject(new Error("Not now"));
    },
    ...more,
  };
  const core = {
    withSession: async <T,>(
      action: (session: { connections: typeof connections }) => Promise<T>
    ): Promise<T> => await action({ connections }),
  };
  const rootRoute = createRootRoute({
    component: () =>
      shown === "row" ? (
        <IntegrationItem identity={who} integration={integration} />
      ) : (
        <DialogUnderTest integration={integration} who={who} />
      ),
  });
  const router = createRouter({
    routeTree: rootRoute,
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
  await settled();
  return sent;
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

/** The row of the tool named `name`: the innermost list item that holds it. */
const row = (name: string): HTMLElement => {
  const found = [...document.querySelectorAll("li")].find(
    (each) =>
      each.textContent?.includes(toolWords(name, "hubspot")) &&
      each.querySelector("li") === null
  );
  if (found === undefined) {
    throw new Error(`No row for ${name}`);
  }
  return found;
};

/** The answers, in the order the dialog lists them. */
const answers = ["View only", "View and change", "Everything", "Choose myself"];

/** The radio of the answer labelled `label`. */
const radio = (label: string): Element | undefined =>
  document.querySelectorAll('[data-slot="radio-group-item"]')[
    answers.indexOf(label)
  ];

/** The toggle `choice` (Off, Read or Write) in the row of the tool named `name`. */
const toggle = (name: string, choice: string): Element | undefined =>
  [...row(name).querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === choice
  );

const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === text
  );

/** Types `text` into `input`, as a person would. */
const type = async (input: Element | null, text: string): Promise<void> => {
  if (!(input instanceof HTMLInputElement)) {
    throw new TypeError("Nothing to type into");
  }
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settled();
};

/**
 * Pastes `text` into `input`, as a browser does: a paste event, and, unless
 * the page took it over, the text put in.
 */
const paste = async (input: Element | null, text: string): Promise<void> => {
  if (!(input instanceof HTMLInputElement)) {
    throw new TypeError("Nothing to paste into");
  }
  await act(async () => {
    const data = new DataTransfer();
    data.setData("text", text);
    const event = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: data,
    });
    if (input.dispatchEvent(event)) {
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.resolve();
  });
  await settled();
};

/** A password with a space before, inside and after it, as some are. */
const spacedPassword = " pass word ";

describe("connecting a connector whose server takes a key", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("sends the key typed, for whom it was chosen, and nothing before one is typed", async () => {
    const id = `mcp_${"0".repeat(32)}`;
    const [keyed] = integrationsOf(
      [{ ...entry("connector", id, "Keyed"), auth: "key" }],
      []
    );
    const asked: unknown[] = [];
    await opened(keyed, {
      connectWithKey: async (request: unknown): Promise<{ url: string }> => {
        asked.push(request);
        return await Promise.reject(new Error("Not now"));
      },
    });
    expect(button("Connect Keyed")?.disabled).toBeTruthy();

    await type(document.querySelector('input[type="password"]'), "key-0001");
    await press(button("Connect Keyed"));
    expect(asked).toStrictEqual([
      {
        source: "connector",
        provider: id,
        scope: "personal",
        key: "key-0001",
        returnTo: `/connectors/connector:${id}`,
      },
    ]);
  });
});

const canva = (
  companyClient?: "needed" | "entered",
  connections: ListedConnection[] = []
): Integration => {
  const [made] = integrationsOf(
    [
      {
        ...entry("connector", "canva", "Canva"),
        ...(companyClient === undefined ? {} : { companyClient }),
      },
    ],
    connections
  );
  if (made === undefined) {
    throw new Error("No integration");
  }
  return made;
};

/** Ada's own connection to Canva, whose access ran out as a release moved its server. */
const adasCanva: ListedConnection = {
  id: "canva-1",
  source: "connector",
  provider: "canva",
  name: "Canva",
  scope: "personal",
  status: "needs_reauth",
  ownerUserId: "u1",
  connectedBy: "u1",
  connectedByName: "Ada",
  accountName: "ada@example.com",
  createdAt: "2026-10-01T00:00:00.000Z",
};

/** Types the client's ID and secret, as pasted with the spaces around them. */
const typeClient = async (): Promise<boolean | undefined> => {
  await type(
    [...document.querySelectorAll("input")].find(
      (input) => input.type !== "password" && input.type !== "radio"
    ) ?? null,
    " acme-grasp "
  );
  const withIdAlone = button("Sign in to Canva")?.disabled;
  await type(
    document.querySelector('input[type="password"]'),
    "acme-grasp-secret\n"
  );
  return withIdAlone;
};

/** Each start the dialog asks core for, refused so the dialog stays. */
const starts = () => {
  const asked: unknown[] = [];
  return {
    asked,
    start: async (request: unknown): Promise<{ url: string }> => {
      asked.push(request);
      return await Promise.reject(new Error("Not now"));
    },
  };
};

describe("connecting a built-in that signs in with the company's own client", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("asks an admin for the client registered at the vendor, its ID and its secret, shows the redirect URL to register, and sends the client with the sign-in", async () => {
    const { asked, start } = starts();
    await opened(canva("needed"), { start });
    const redirect = document.body.textContent?.includes(
      `${window.location.origin}/api/connections/callback`
    );
    const before = button("Sign in to Canva")?.disabled;
    const withIdAlone = await typeClient();
    await press(button("Sign in to Canva"));
    expect({ redirect, before, withIdAlone, asked }).toStrictEqual({
      redirect: true,
      before: true,
      withIdAlone: true,
      asked: [
        {
          provider: "canva",
          scope: "personal",
          returnTo: "/connectors/connector:canva",
          client: { id: "acme-grasp", secret: "acme-grasp-secret" },
        },
      ],
    });
  });

  it("lets an admin enter the client again, saying everyone signed in through the one it has signs in again", async () => {
    const { asked, start } = starts();
    await opened(canva("entered"), { start });
    // The fields typed into, not the cards that choose who uses it.
    const before = document.querySelectorAll("input:not([type=radio])").length;
    await press(button("Enter the client again"));
    const said = document.body.textContent ?? "";
    await typeClient();
    await press(button("Sign in to Canva"));
    expect({
      before,
      title: said.includes("Enter the client for Canva again"),
      warned: said.includes(
        "Everyone signed in to Canva through the client it has now then has to sign in again. Access given through the previous app stays valid at Canva until that app or its secret is turned off there."
      ),
      asked,
    }).toStrictEqual({
      before: 0,
      title: true,
      warned: true,
      asked: [
        {
          provider: "canva",
          scope: "personal",
          returnTo: "/connectors/connector:canva",
          client: { id: "acme-grasp", secret: "acme-grasp-secret" },
        },
      ],
    });
  });

  it("tells a member that started it as a release moved it that an admin connects it", async () => {
    const member: Identity = { ...admin, role: "user" };
    await opened(
      canva("entered"),
      {
        start: async (): Promise<{ url: string }> =>
          await Promise.reject(
            Object.assign(new Error("That server takes only clients."), {
              code: "connection.client_required",
            })
          ),
      },
      member
    );
    await press(button("Sign in to Canva"));
    expect({
      said: document.querySelector('[role="alert"]')?.textContent,
      offered: button("Enter the client again"),
    }).toStrictEqual({
      said: "An admin connects this for everyone.",
      offered: undefined,
    });
  });

  it("is signed in to again by an admin alone while it waits for the company's client, whose fields the dialog explains", async () => {
    const member: Identity = { ...admin, role: "user" };
    const waiting = canva("needed", [adasCanva]);
    await opened(waiting, {}, member, "row");
    const offeredMember = button("Sign in again") !== undefined;
    act(() => {
      root?.unmount();
    });
    document.body.innerHTML = "";
    const { asked, start } = starts();
    await opened(waiting, { start }, admin, "row");
    await press(button("Sign in again"));
    const explained = document.body.textContent.includes(
      "Canva signs in through an app your company registers with Canva."
    );
    await typeClient();
    await press(button("Sign in to Canva"));
    expect({ offeredMember, explained, asked }).toStrictEqual({
      offeredMember: false,
      explained: true,
      asked: [
        {
          provider: "canva",
          scope: "personal",
          returnTo: "/connectors/connector:canva?again=1",
          client: { id: "acme-grasp", secret: "acme-grasp-secret" },
        },
      ],
    });
  });

  it("is connected by an admin alone until the company's client is in", () => {
    const member: Identity = { ...admin, role: "user" };
    expect({
      admin: canConnect(canva("needed"), admin),
      member: canConnect(canva("needed"), member),
      afterwards: canConnect(canva("entered"), member),
    }).toStrictEqual({ admin: true, member: false, afterwards: true });
  });
});

/**
 * Each input of the form, by its label: as typed, or hidden, and what the
 * browser may fill in.
 */
const inputs = (): [string, string, string][] =>
  [...document.querySelectorAll("form label")].map((label) => {
    const input = label.parentElement?.querySelector("input");
    return [
      label.textContent ?? "",
      input?.type ?? "none",
      input?.autocomplete ?? "none",
    ];
  });

/** The input labelled `name`. */
const field = (name: string): HTMLInputElement | null =>
  [...document.querySelectorAll("form label")]
    .find((label) => label.textContent === name)
    ?.parentElement?.querySelector("input") ?? null;

/** What is typed in each input, in order. */
const typed = (): string[] =>
  [...document.querySelectorAll("form input")].map((input) =>
    input instanceof HTMLInputElement ? input.value : ""
  );

/**
 * Enter in `input`, as a browser takes it (HTML's implicit submission):
 * its form's default button, the first submit button of the form, is
 * pressed, unless it is disabled; with none, a form of more than one
 * field submits nothing.
 */
const enter = async (input: HTMLInputElement | null): Promise<void> => {
  const submit = [...(input?.form?.elements ?? [])].find(
    (each): each is HTMLButtonElement =>
      each instanceof HTMLButtonElement && each.type === "submit"
  );
  if (submit === undefined || submit.disabled) {
    await settled();
    return;
  }
  await press(submit);
};

describe("connecting an app that signs in with a login", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  const erpEntry = {
    ...entry("native", "erp", "Erp"),
    auth: "key" as const,
    login: {
      fields: ["userName", "password", "tenantKey"],
      account: "userName",
    },
    sharedOnly: true as const,
  };
  const [erp] = integrationsOf([erpEntry], []);

  /** The company's connection to it, whose access ran out. */
  const ranOut: ListedConnection = {
    id: "erp-1",
    source: "native",
    provider: "erp",
    name: "Erp",
    scope: "shared",
    status: "needs_reauth",
    ownerUserId: null,
    connectedBy: "u1",
    connectedByName: "Ada",
    accountName: "erp-user",
    createdAt: "2026-10-01T00:00:00.000Z",
  };

  const password = "correct horse";

  /** Types each field of a login, in order. */
  const fillIn = async (): Promise<void> => {
    await type(field("userName"), "erp-user");
    await type(field("password"), password);
    await type(field("tenantKey"), "tenant-secret");
  };

  it("shows one input per field it declares, by its name, the account as typed and every other hidden, and sends each field typed, for the company, once every one is filled", async () => {
    const asked: unknown[] = [];
    await opened(erp, {
      connectWithKey: async (request: unknown): Promise<{ url: string }> => {
        asked.push(request);
        return await Promise.reject(new Error("Not now"));
      },
    });
    const shown = inputs();
    await type(field("userName"), "erp-user");
    await type(field("password"), password);
    const partly = button("Connect Erp")?.disabled;
    await type(field("tenantKey"), "tenant-secret");
    await press(button("Connect Erp"));
    expect({
      shown,
      choice: document.body.textContent.includes("Just for you"),
      partly,
      asked,
    }).toStrictEqual({
      shown: [
        ["userName", "text", "off"],
        ["password", "password", "off"],
        ["tenantKey", "password", "off"],
      ],
      choice: false,
      partly: true,
      asked: [
        {
          source: "native",
          provider: "erp",
          scope: "shared",
          fields: {
            userName: "erp-user",
            password,
            tenantKey: "tenant-secret",
          },
          returnTo: "/connectors/native:erp",
        },
      ],
    });
  });

  it("says the app didn't accept what was typed and keeps it to put right; any other failure clears every field, and neither says a value", async () => {
    const failures = ["connection.provider_refused", "connection.invalid"];
    await opened(erp, {
      connectWithKey: async (): Promise<{ url: string }> =>
        await Promise.reject(
          Object.assign(new Error("Refused"), { code: failures.shift() })
        ),
    });
    await fillIn();
    await press(button("Connect Erp"));
    const refused = {
      said: document.body.textContent.includes(
        "Erp didn't accept these sign-in details. Check them and try again."
      ),
      typed: typed(),
    };
    await press(button("Connect Erp"));
    expect({
      refused,
      failed: typed(),
      shown: [password, "tenant-secret"].some((value) =>
        document.body.textContent.includes(value)
      ),
    }).toStrictEqual({
      refused: {
        said: true,
        typed: ["erp-user", password, "tenant-secret"],
      },
      failed: ["", "", ""],
      shown: false,
    });
  });

  it("keeps nothing typed once closed: opened again, every field is empty", async () => {
    await opened(erp, {
      connectWithKey: async (): Promise<{ url: string }> =>
        await Promise.reject(new Error("Not now")),
    });
    await fillIn();
    await setDialogOpen(false);
    await settled();
    await setDialogOpen(true);
    await settled();
    expect(typed()).toStrictEqual(["", "", ""]);
  });

  it("sends a password exactly as it was pasted or typed, its spaces kept", async () => {
    const asked: unknown[] = [];
    await opened(erp, {
      connectWithKey: async (request: unknown): Promise<{ url: string }> => {
        asked.push(request);
        return await Promise.reject(new Error("Not now"));
      },
    });
    await type(field("userName"), "erp-user");
    await paste(field("password"), spacedPassword);
    await type(field("tenantKey"), spacedPassword);
    await press(button("Connect Erp"));
    expect(asked).toStrictEqual([
      {
        source: "native",
        provider: "erp",
        scope: "shared",
        fields: {
          userName: "erp-user",
          password: spacedPassword,
          tenantKey: spacedPassword,
        },
        returnTo: "/connectors/native:erp",
      },
    ]);
  });

  it("connects on Enter in any field once every one is filled, once, and not while one is empty", async () => {
    const asked: unknown[] = [];
    await opened(erp, {
      connectWithKey: async (request: unknown): Promise<{ url: string }> => {
        asked.push(request);
        return await Promise.reject(new Error("Not now"));
      },
    });
    await type(field("userName"), "erp-user");
    await type(field("password"), password);
    await enter(field("password"));
    const partly = asked.length;
    await type(field("tenantKey"), "tenant-secret");
    await enter(field("userName"));
    expect({ partly, asked: asked.length }).toStrictEqual({
      partly: 0,
      asked: 1,
    });
  });

  it("connects on Enter at a server of the company's own only once its address is typed, not while it is spaces alone", async () => {
    const [atServer] = integrationsOf(
      [{ ...erpEntry, hosts: [{ template: "{host}", under: null }] }],
      []
    );
    const asked: unknown[] = [];
    await opened(atServer, {
      connectWithKey: async (request: unknown): Promise<{ url: string }> => {
        asked.push(request);
        return await Promise.reject(new Error("Not now"));
      },
    });
    await type(field("Server address"), "   ");
    await fillIn();
    await enter(field("userName"));
    const blank = asked.length;
    await type(field("Server address"), "erp.acme.test");
    await enter(field("userName"));
    expect({ blank, asked }).toStrictEqual({
      blank: 0,
      asked: [
        {
          source: "native",
          provider: "erp",
          scope: "shared",
          fields: {
            userName: "erp-user",
            password,
            tenantKey: "tenant-secret",
          },
          hosts: { "{host}": "erp.acme.test" },
          returnTo: "/connectors/native:erp",
        },
      ],
    });
  });

  it("is listed as connecting with sign-in details", async () => {
    await opened(erp, {}, admin, "row");
    expect(
      document.body.textContent.includes("Connects with sign-in details")
    ).toBeTruthy();
  });

  it("is signed in to again by an admin from its row, for the company, with the fields typed", async () => {
    const [expired] = integrationsOf([erpEntry], [ranOut]);
    const asked: unknown[] = [];
    await opened(
      expired,
      {
        connectWithKey: async (request: unknown): Promise<{ url: string }> => {
          asked.push(request);
          return await Promise.reject(new Error("Not now"));
        },
      },
      admin,
      "row"
    );
    await press(button("Sign in again"));
    const title = document.body.textContent.includes("Sign in to Erp again");
    await fillIn();
    await press(button("Connect Erp"));
    expect({ title, asked }).toStrictEqual({
      title: true,
      asked: [
        {
          source: "native",
          provider: "erp",
          scope: "shared",
          fields: {
            userName: "erp-user",
            password,
            tenantKey: "tenant-secret",
          },
          returnTo: "/connectors/native:erp?again=1",
        },
      ],
    });
  });

  it("is connected by an admin alone", () => {
    if (erp === undefined) {
      throw new Error("No integration");
    }
    expect([
      canConnect(erp, admin),
      canConnect(erp, { ...admin, role: "user" }),
    ]).toStrictEqual([true, false]);
  });
});

/** Core refusing every attempt with `code`, recording each request. */
const refusing = (code: string, asked: unknown[]) => ({
  connectWithKey: async (request: unknown): Promise<{ url: string }> => {
    asked.push(request);
    return await Promise.reject(Object.assign(new Error("Refused"), { code }));
  },
});

describe("connecting an app at an address of the company's own", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  /** An app at a server only an admin names, for the company. */
  const serverEntry = {
    ...entry("native", "ledger", "Ledger"),
    auth: "key" as const,
    hosts: [{ template: "{host}", under: null }],
    sharedOnly: true as const,
  };
  const [ledger] = integrationsOf([serverEntry], []);

  /** An app at the company's own name under the vendor's. */
  const [books] = integrationsOf(
    [
      {
        ...entry("native", "books", "Books"),
        auth: "key" as const,
        hosts: [{ template: "{company}.books.test", under: "books.test" }],
      },
    ],
    []
  );

  it("asks an admin for the server's address beside the key, says the key goes there, and sends both, for the company, once both are typed", async () => {
    const asked: unknown[] = [];
    await opened(ledger, refusing("connection.provider_unavailable", asked));
    const shown = inputs();
    const said = document.body.textContent.includes(
      "Grasp sends the key to this server. Enter your company's own Ledger server."
    );
    await type(field("Server address"), " erp.acme.test ");
    const hostOnly = button("Connect Ledger")?.disabled;
    await type(document.querySelector('input[type="password"]'), "key-0001");
    await press(button("Connect Ledger"));
    expect({
      shown,
      said,
      choice: document.body.textContent.includes("Just for you"),
      hostOnly,
      asked,
    }).toStrictEqual({
      shown: [
        ["Server address", "text", "off"],
        ["Key", "password", "off"],
      ],
      said: true,
      choice: false,
      hostOnly: true,
      asked: [
        {
          source: "native",
          provider: "ledger",
          scope: "shared",
          key: "key-0001",
          hosts: { "{host}": "erp.acme.test" },
          returnTo: "/connectors/native:ledger",
        },
      ],
    });
  });

  it("connects on Enter in the address or the key once both are typed, once, and not before", async () => {
    const asked: unknown[] = [];
    await opened(ledger, refusing("connection.provider_unavailable", asked));
    await type(field("Server address"), "erp.acme.test");
    await enter(field("Server address"));
    const hostOnly = asked.length;
    await type(document.querySelector('input[type="password"]'), "key-0001");
    await enter(field("Server address"));
    expect({ hostOnly, asked: asked.length }).toStrictEqual({
      hostOnly: 0,
      asked: 1,
    });
  });

  it("says what to enter when the address isn't one Grasp can use, and keeps the address to put right", async () => {
    await opened(ledger, refusing("connection.host_invalid", []));
    await type(field("Server address"), "10.0.0.8:8443");
    await type(document.querySelector('input[type="password"]'), "key-0001");
    await press(button("Connect Ledger"));
    expect({
      said: document.body.textContent.includes(
        "Grasp can't use that address. Enter only the server's name, such as erp.example.com, without https://, a port or a path. An IP address can't be used."
      ),
      kept: field("Server address")?.value,
    }).toStrictEqual({ said: true, kept: "10.0.0.8:8443" });
  });

  it("is connected at a whole server's address by an admin alone, and at a name under the vendor's by anyone, for themselves", () => {
    const member: Identity = { ...admin, role: "user" };
    if (ledger === undefined || books === undefined) {
      throw new Error("No integration");
    }
    expect([
      canConnect(ledger, admin),
      canConnect(ledger, member),
      canConnect(books, member),
    ]).toStrictEqual([true, false, true]);
  });

  it("asks a member for their company's address under the vendor's name, and names that name when the address isn't under it", async () => {
    const asked: unknown[] = [];
    await opened(books, refusing("connection.host_invalid", asked), {
      ...admin,
      role: "user",
    });
    const shown = inputs();
    const described = document.body.textContent.includes(
      "Your company's address at books.test."
    );
    await type(field("Books address"), "acme.other.test");
    await type(document.querySelector('input[type="password"]'), "key-0001");
    await press(button("Connect Books"));
    expect({
      shown,
      described,
      said: document.body.textContent.includes(
        "Grasp can't use that address. Enter your company's address at books.test, such as acme.books.test, without https:// or a path."
      ),
      asked,
    }).toStrictEqual({
      shown: [
        ["Books address", "text", "off"],
        ["Key", "password", "off"],
      ],
      described: true,
      said: true,
      asked: [
        {
          source: "native",
          provider: "books",
          scope: "personal",
          key: "key-0001",
          hosts: { "{company}.books.test": "acme.other.test" },
          returnTo: "/connectors/native:books",
        },
      ],
    });
  });

  it("names the domain of each of several addresses under vendors' names, and says to enter each as its field says when one isn't one Grasp can use, never a whole server's example", async () => {
    const [twice] = integrationsOf(
      [
        {
          ...entry("native", "books", "Books"),
          auth: "key" as const,
          hosts: [
            { template: "{company}.books.test", under: "books.test" },
            { template: "{company}.files.test", under: "files.test" },
          ],
        },
      ],
      []
    );
    if (twice === undefined) {
      throw new Error("No integration");
    }
    await opened(twice, refusing("connection.host_invalid", []));
    const labels = [...document.querySelectorAll("label")]
      .map(({ textContent }) => textContent)
      .filter((text) => text.includes("address"));
    const addresses = document.querySelectorAll('input[type="text"]');
    await type(addresses.item(0), "acme.books.test");
    await type(addresses.item(1), "acme.other.test");
    await type(document.querySelector('input[type="password"]'), "key-0001");
    await press(button("Connect Books"));
    const text = document.body.textContent;
    expect({
      labels,
      each: text.includes(
        "Grasp can't use one of these addresses. Enter each as the line under its field says, without https:// or a path."
      ),
      wholeServer: text.includes("erp.example.com"),
    }).toStrictEqual({
      labels: ["Books address at books.test", "Books address at files.test"],
      each: true,
      wholeServer: false,
    });
  });
});

describe("connecting as one of Grasp's staff", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("connects for the company alone, never just for them, with no choice offered", async () => {
    const id = `mcp_${"2".repeat(32)}`;
    const [keyed] = integrationsOf(
      [{ ...entry("connector", id, "Keyed"), auth: "key" }],
      []
    );
    const asked: unknown[] = [];
    await opened(
      keyed,
      {
        connectWithKey: async (request: unknown): Promise<{ url: string }> => {
          asked.push(request);
          return await Promise.reject(new Error("Not now"));
        },
      },
      { ...admin, staff: true }
    );
    const offered = {
      personal: document.body.textContent.includes("Just for you"),
    };

    await type(document.querySelector('input[type="password"]'), "key-0001");
    await press(button("Connect Keyed"));
    expect({ offered, asked }).toStrictEqual({
      offered: { personal: false },
      asked: [
        {
          source: "connector",
          provider: id,
          scope: "shared",
          key: "key-0001",
          returnTo: `/connectors/connector:${id}`,
        },
      ],
    });
  });
});

describe("connecting a connector reached through the company network", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("connects it for everyone, with no choice of who uses it, and says where it goes", async () => {
    const id = `mcp_${"1".repeat(32)}`;
    const [inside] = integrationsOf(
      [
        {
          ...entry("connector", id, "Ledger"),
          auth: "key",
          companyNetwork: "http://10.0.0.8:8080",
        },
      ],
      []
    );
    const asked: unknown[] = [];
    await opened(inside, {
      connectWithKey: async (request: unknown): Promise<{ url: string }> => {
        asked.push(request);
        return await Promise.reject(new Error("Not now"));
      },
    });
    expect(document.body.textContent).not.toContain("Just for you");
    expect(document.body.textContent).toContain(
      "Grasp reaches it through your company network at http://10.0.0.8:8080."
    );

    await type(document.querySelector('input[type="password"]'), "key-0001");
    await press(button("Connect Ledger"));
    expect(asked).toStrictEqual([
      {
        source: "connector",
        provider: id,
        scope: "shared",
        key: "key-0001",
        returnTo: `/connectors/connector:${id}`,
      },
    ]);
  });
});

describe("choosing what Grasp may do in a toolkit", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("starts with every tool that only views on, as Read, and nothing that changes things", async () => {
    const sent = await opened(hubspot);
    expect(document.body.textContent).toContain("1 actions, all view only");
    await press(button("Allow and sign in"));
    expect(sent).toStrictEqual([
      [{ name: "HUBSPOT_LIST_CONTACTS", read: true }],
    ]);
  });

  it("sends a toolkit's password exactly as it was pasted, its spaces kept", async () => {
    const [keyed] = integrationsOf(
      [{ ...entry("composio", "acme", "Acme"), auth: "key" }],
      []
    );
    const values: unknown[] = [];
    await opened(keyed, {
      keyFields: async (): Promise<ToolkitKeyField[]> =>
        await Promise.resolve([
          {
            name: "password",
            label: "Password",
            description: null,
            required: true,
            secret: true,
          },
        ]),
      connectToolkitWithKey: async (request: {
        values: unknown;
      }): Promise<{ url: string }> => {
        values.push(request.values);
        return await Promise.reject(new Error("Not now"));
      },
    });
    await paste(
      document.querySelector('input[type="password"]'),
      spacedPassword
    );
    await press(button("Allow and connect"));
    expect(values).toStrictEqual([{ password: spacedPassword }]);
  });

  it("shows what a refused start names for support under its refusal, only in its form", async () => {
    await opened(hubspot, {
      connectToolkit: async (): Promise<{ url: string }> =>
        await Promise.reject(
          Object.assign(
            new Error(
              "This didn't finish at the service, so nothing changed. Try again."
            ),
            {
              code: "connection.provider_refused",
              details: {
                reason: "auth_config:http_403",
                release: "26.11.900",
                version: "evil.example",
              },
            }
          )
        ),
    });
    await press(button("Allow and sign in"));
    expect(
      document.querySelector('[role="alert"] [data-reason]')?.textContent
    ).toBe(
      "Details for support: auth_config:http_403 (release 26.11.900, connect –)"
    );
  });

  it("turns on what changes things, as Write, in one choice", async () => {
    const sent = await opened(hubspot);
    await press(radio("View and change"));
    await press(button("Allow and sign in"));
    expect(sent).toStrictEqual([
      [{ name: "HUBSPOT_LIST_CONTACTS", read: true }, "HUBSPOT_CREATE_NOTE"],
    ]);
  });

  it("sends each tool as it was last set when choosing per action, and offers Read only where Composio says the tool only reads", async () => {
    const sent = await opened(hubspot);
    await press(radio("Choose myself"));
    const offered = {
      reads: toggle("HUBSPOT_LIST_CONTACTS", "Read") !== undefined,
      changes: toggle("HUBSPOT_CREATE_NOTE", "Read") !== undefined,
    };
    await press(toggle("HUBSPOT_LIST_CONTACTS", "Off"));
    await press(toggle("HUBSPOT_CREATE_NOTE", "Write"));
    await press(button("Allow and sign in"));
    expect({ offered, sent }).toStrictEqual({
      offered: { reads: true, changes: false },
      sent: [["HUBSPOT_CREATE_NOTE"]],
    });
  });

  it("can't connect with every tool off", async () => {
    await opened(hubspot);
    await press(radio("Choose myself"));
    await press(toggle("HUBSPOT_LIST_CONTACTS", "Off"));
    expect(document.body.textContent).toContain("Nothing turned on yet");
    expect(button("Allow and sign in")?.disabled).toBeTruthy();
  });
});
