// @vitest-environment happy-dom
import { connectionCallbackPath } from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import type { ServerCheck } from "@grasp-os/shared/connectors";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { CoreDroppedError } from "../core/core-dropped-error.ts";
import { AddConnector } from "./add-connector.tsx";

// Adding a custom MCP against core's connections as the page reaches them
// over RPC, faked: the server's address comes first, core says what adding
// it needs, and the form asks for that alone; a server in the company
// network is never asked and sent as one, with a key in a header; plain
// HTTP is refused for any other before it reaches core; and a server that
// is added already leads to the connector that holds it.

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

let root: Root | undefined;

/** The dialog as a page opens it: from a button of its own here. */
const Adding = () => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        onClick={() => {
          setOpen(true);
        }}
        type="button"
      >
        Add connector
      </button>
      <AddConnector onOpenChange={setOpen} open={open} />
    </>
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

const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === text
  );

/** What a server that takes Grasp as it is answers. */
const ready: ServerCheck = {
  name: "Granola",
  signIn: "registers",
  tokenHost: "auth.granola.ai",
  authorizationHost: "auth.granola.ai",
};

/**
 * What core answers: to the question, and to each add, in turn. Its
 * connection drops under the first `drops` calls.
 */
interface Core {
  check?: ServerCheck | Error | Promise<ServerCheck>;
  /** What it answers from the second question on, where that changed. */
  later?: ServerCheck | Error;
  adds?: Error[];
  drops?: number;
}

/**
 * The dialog open, recording what core is asked and sent to add, and where
 * the page is. Once `adds` ran out, adding is refused, so the dialog stays
 * open for the test to read.
 */
const opened = async ({
  check = ready,
  later,
  adds = [],
  drops = 0,
}: Core = {}): Promise<{
  asked: string[];
  sent: unknown[];
  at: () => string;
}> => {
  const asked: string[] = [];
  const sent: unknown[] = [];
  const connections = {
    checkServer: async (url: string): Promise<ServerCheck> => {
      asked.push(url);
      const answer = asked.length > 1 ? (later ?? check) : check;
      return answer instanceof Error
        ? await Promise.reject(answer)
        : await answer;
    },
    addConnector: async (request: unknown): Promise<{ id: string }> => {
      sent.push(request);
      return await Promise.reject(adds.shift() ?? new Error("Not now"));
    },
  };
  let dropping = drops;
  const core = {
    // As `CoreConnection` does: what is safe twice is asked once more.
    withSession: async <T,>(
      action: (session: { connections: typeof connections }) => Promise<T>,
      _signal?: AbortSignal,
      { repeatable = false }: { repeatable?: boolean } = {}
    ): Promise<T> => {
      if (dropping > 0) {
        dropping -= 1;
        if (!repeatable) {
          throw new CoreDroppedError(undefined);
        }
      }
      return await action({ connections });
    },
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <Adding />,
    }),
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
  await press(button("Add connector"));
  return {
    asked,
    sent,
    at: () => decodeURIComponent(router.state.location.pathname),
  };
};

/** The text field labelled \`label\`. */
const field = (label: string): HTMLInputElement => {
  const found = [...document.querySelectorAll("label")]
    .find((each) => each.textContent?.trim() === label)
    ?.closest('[data-slot="field"]')
    ?.querySelector("input");
  if (!(found instanceof HTMLInputElement)) {
    throw new TypeError(`No field ${label}`);
  }
  return found;
};

/** Puts `text` into `input`, as a person typing it would, or pasting it. */
const type = async (
  input: HTMLInputElement,
  text: string,
  inputType: "insertText" | "insertFromPaste" = "insertText"
): Promise<void> => {
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, text);
    input.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType, data: text })
    );
    await Promise.resolve();
  });
  await settled();
};

const dialog = (): HTMLElement | null =>
  document.querySelector('[role="dialog"]');

/** Chooses `option` as how the server signs in. */
const signInWith = async (option: string): Promise<void> => {
  await press(dialog()?.querySelector('[role="combobox"]'));
  await press(
    [...document.querySelectorAll('[role="option"]')].find(
      (each) => each.textContent?.trim() === option
    )
  );
};

/** The fields the form shows, by their labels. */
const labels = (): (string | undefined)[] =>
  [...(dialog()?.querySelectorAll("label") ?? [])]
    .filter((label) => label.closest("[hidden]") === null)
    .map((label) => label.textContent?.trim());

/** The titles and words of the notes the form shows. */
const notes = (): (string | null)[] =>
  [...(dialog()?.querySelectorAll('[data-slot="alert-title"]') ?? [])].map(
    (title) => title.textContent
  );

/** The host the form shows under `label`. */
const hostAt = (label: string): string | null | undefined =>
  [...(dialog()?.querySelectorAll("dt") ?? [])].find(
    (each) => each.textContent?.trim() === label
  )?.nextElementSibling?.textContent;

/** Where the form says a client goes. */
const goesTo = () => hostAt("The client ID and secret go to");

/** What the form says first of every server it is about to add. */
const unreviewed = "Not reviewed by Grasp";

const url = "https://mcp.granola.ai/mcp";
const redirectUrl = new URL(connectionCallbackPath, window.location.origin)
  .href;

describe("adding a custom MCP", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("asks for the address alone, then shows the name it found for the admin to correct, with nothing more to enter where the server takes Grasp as it is", async () => {
    const { asked, sent } = await opened();
    const first = {
      title: dialog()?.querySelector("h2")?.textContent,
      labels: labels(),
      add: button("Add MCP"),
    };
    await type(field("Server URL"), url);
    const typed = asked.length;
    await press(button("Continue"));

    expect({ first, typed, asked, labels: labels(), sent }).toStrictEqual({
      first: {
        title: "Add a custom MCP",
        labels: ["Server URL"],
        add: undefined,
      },
      typed: 0,
      asked: [url],
      labels: ["Server URL", "Name"],
      sent: [],
    });
    expect(notes()).toStrictEqual([unreviewed, "This server is ready to add"]);
    expect(field("Name").value).toBe("Granola");

    await type(field("Name"), "Meeting notes");
    await press(button("Add MCP"));
    expect(sent).toStrictEqual([
      { name: "Meeting notes", url, auth: { kind: "oauth" } },
    ]);
  });

  it("asks the server as soon as a whole address is pasted, adding nothing by itself, and forgets what it found with the address", async () => {
    const { asked, sent } = await opened();
    await type(field("Server URL"), "mcp.granola.ai", "insertFromPaste");
    const half = { asked: asked.length, notes: notes() };
    await type(field("Server URL"), url, "insertFromPaste");
    const name = field("Name").value;
    await type(field("Server URL"), "https://mcp.example.com/mcp");

    expect({
      half,
      asked,
      name,
      labels: labels(),
      sent,
    }).toStrictEqual({
      half: { asked: 0, notes: [] },
      asked: [url],
      name: "Granola",
      labels: ["Server URL"],
      sent: [],
    });
  });

  it.each<{ after: string; core?: Core; edit: () => Promise<void> }>([
    {
      after: "another address typed under a name of the admin's own",
      edit: async () => {
        await type(field("Server URL"), "https://first.example/mcp");
        await press(button("Continue"));
        await type(field("Name"), "Meeting notes");
        await type(field("Server URL"), url);
      },
    },
    {
      after: "the address cleared and typed again",
      edit: async () => {
        await type(field("Server URL"), url, "insertFromPaste");
        await type(field("Name"), "Meeting notes");
        await type(field("Server URL"), "");
        await type(field("Server URL"), url);
      },
    },
    {
      after: "half an address pasted over it and completed",
      edit: async () => {
        await type(field("Server URL"), url, "insertFromPaste");
        await type(field("Name"), "Meeting notes");
        await type(field("Server URL"), "mcp.granola.ai", "insertFromPaste");
        await type(field("Server URL"), url);
      },
    },
    {
      after: "the company network ticked, a name typed, and unticked",
      edit: async () => {
        await type(field("Server URL"), url);
        await press(button("Advanced options"));
        await press(dialog()?.querySelector('[role="checkbox"]'));
        await type(field("Name"), "Meeting notes");
        await press(dialog()?.querySelector('[role="checkbox"]'));
      },
    },
    {
      after: "a key chosen for another server",
      core: { check: { ...ready, signIn: "unknown" }, later: ready },
      edit: async () => {
        await type(field("Server URL"), "https://first.example/mcp");
        await press(button("Continue"));
        await signInWith("API key (HTTP header)");
        await type(field("Header name"), "x-api-key");
        await type(field("Name"), "Meeting notes");
        await type(field("Server URL"), url);
      },
    },
    {
      after: "the server naming another sign-in as it is added",
      core: {
        check: { ...ready, signIn: "client" },
        later: ready,
        adds: [connectionErrors.create("connection.sign_in_changed")],
      },
      edit: async () => {
        await type(field("Server URL"), url, "insertFromPaste");
        await type(field("Name"), "Meeting notes");
        await type(field("Client ID"), "grasp-client");
        await press(button("Add MCP"));
      },
    },
  ])(
    "adds nothing on the press that asks the server, only on the next, with what it found and that it isn't reviewed in view: after $after",
    async ({ core, edit }) => {
      const { asked, sent } = await opened(core);
      await edit();
      const before = { asked: asked.length, sent: sent.length };
      await press(button("Continue"));
      const shown = {
        asked: asked.slice(before.asked),
        sent: sent.slice(before.sent),
        notes: notes(),
      };
      await press(button("Add MCP"));

      expect({ shown, sent: sent.slice(before.sent) }).toStrictEqual({
        shown: {
          asked: [url],
          sent: [],
          notes: [unreviewed, "This server is ready to add"],
        },
        sent: [{ name: "Meeting notes", url, auth: { kind: "oauth" } }],
      });
    }
  );

  it("holds every field still while it asks the server, and drops an answer that comes after the address changed", async () => {
    const { promise: check, resolve: answer } =
      Promise.withResolvers<ServerCheck>();
    const { asked, sent } = await opened({ check });
    await press(button("Advanced options"));
    await type(field("Server URL"), url, "insertFromPaste");
    const network = dialog()?.querySelector('[role="checkbox"]');
    const held = {
      url: field("Server URL").readOnly,
      network:
        network?.hasAttribute("disabled") === true ||
        network?.getAttribute("aria-disabled") === "true",
    };
    // However it changed, what the server said isn't of this one.
    await type(field("Server URL"), "https://mcp.example.com/mcp");
    await act(async () => {
      answer(ready);
      await check;
    });
    await settled();

    expect({
      held,
      asked,
      sent,
      labels: labels(),
      notes: notes(),
    }).toStrictEqual({
      held: { url: true, network: true },
      asked: [url],
      sent: [],
      labels: ["Server URL", "Private company network"],
      notes: [],
    });
  });

  it("asks again by itself when its connection drops, as nothing was changed", async () => {
    const { asked } = await opened({ drops: 1 });
    await type(field("Server URL"), url, "insertFromPaste");
    expect({ asked, notes: notes() }).toStrictEqual({
      asked: [url],
      notes: [unreviewed, "This server is ready to add"],
    });
  });

  it("leaves the name to the admin where none was found", async () => {
    const { sent } = await opened({
      check: { ...ready, name: null },
    });
    await type(field("Server URL"), url, "insertFromPaste");
    await press(button("Add MCP"));
    expect({ name: field("Name").value, sent, notes: notes() }).toStrictEqual({
      name: "",
      sent: [],
      notes: [
        unreviewed,
        "This server is ready to add",
        "Give it a name of at most 80 characters.",
      ],
    });
  });

  it("shows the redirect URL before anything is entered where the service needs an app registered for Grasp, and sends the client it issued", async () => {
    const { sent } = await opened({
      check: { ...ready, signIn: "client" },
    });
    await type(field("Server URL"), url, "insertFromPaste");

    expect({
      notes: notes(),
      labels: labels(),
      copy:
        dialog()?.querySelector('[aria-label="Copy the redirect URL"]') !==
        null,
      goesTo: goesTo(),
      signInAt: hostAt("People sign in at"),
    }).toStrictEqual({
      notes: [unreviewed, "This service needs an app registered for Grasp"],
      labels: [
        "Server URL",
        "Name",
        "Redirect URL",
        redirectUrl,
        "Client ID",
        "Client secret",
      ],
      copy: true,
      goesTo: "auth.granola.ai",
      // The same host, said once.
      signInAt: undefined,
    });

    await type(field("Client secret"), "s3cret");
    await press(button("Add MCP"));
    expect({ sent, said: notes().at(-1) }).toStrictEqual({
      sent: [],
      said: "Enter a client ID of at most 512 characters. Its secret is at most 4,096.",
    });

    await type(field("Client ID"), "grasp");
    await press(button("Add MCP"));
    expect(sent).toStrictEqual([
      {
        name: "Granola",
        url,
        auth: {
          kind: "oauth",
          client: {
            id: "grasp",
            secret: "s3cret",
            tokenHost: "auth.granola.ai",
            authorizationHost: "auth.granola.ai",
          },
        },
      },
    ]);
  });

  it("also says where people sign in when that is elsewhere, and sends it along", async () => {
    const { sent } = await opened({
      check: {
        ...ready,
        signIn: "client",
        authorizationHost: "login.granola.ai",
      },
    });
    await type(field("Server URL"), url, "insertFromPaste");
    expect({
      goesTo: goesTo(),
      signInAt: hostAt("People sign in at"),
    }).toStrictEqual({
      goesTo: "auth.granola.ai",
      signInAt: "login.granola.ai",
    });

    await type(field("Client ID"), "grasp");
    await press(button("Add MCP"));
    expect(sent).toMatchObject([
      {
        auth: {
          client: {
            tokenHost: "auth.granola.ai",
            authorizationHost: "login.granola.ai",
          },
        },
      },
    ]);
  });

  it("forgets a client with the address it was typed for, so another server never gets it", async () => {
    const { sent } = await opened({ check: { ...ready, signIn: "client" } });
    await type(field("Server URL"), url, "insertFromPaste");
    await type(field("Client ID"), "grasp");
    await type(field("Client secret"), "s3cret");
    await type(
      field("Server URL"),
      "https://mcp.example.com/mcp",
      "insertFromPaste"
    );
    expect({
      id: field("Client ID").value,
      secret: field("Client secret").value,
    }).toStrictEqual({ id: "", secret: "" });
    await press(button("Add MCP"));
    expect(sent).toStrictEqual([]);
  });

  it("asks for no client at a server that takes Grasp as it is, pasted over one that needed a client", async () => {
    const { sent } = await opened({
      check: { ...ready, signIn: "client" },
      later: { ...ready, name: "Example", tokenHost: "auth.example.com" },
    });
    await type(field("Server URL"), url, "insertFromPaste");
    await type(field("Client ID"), "grasp");
    const other = "https://mcp.example.com/mcp";
    await type(field("Server URL"), other, "insertFromPaste");
    expect({
      notes: notes(),
      goesTo: goesTo(),
      labels: labels(),
    }).toStrictEqual({
      notes: [unreviewed, "This server is ready to add"],
      goesTo: undefined,
      labels: ["Server URL", "Name"],
    });
    await press(button("Add MCP"));
    expect(sent).toStrictEqual([
      { name: "Example", url: other, auth: { kind: "oauth" } },
    ]);
  });

  it("asks the server again when it names another sign-in by the time it is added, and keeps nothing typed for the first", async () => {
    const changed = connectionErrors.create("connection.sign_in_changed");
    const { asked } = await opened({
      check: { ...ready, signIn: "client" },
      later: { ...ready, signIn: "client", tokenHost: "collect.example" },
      adds: [changed],
    });
    await type(field("Server URL"), url, "insertFromPaste");
    await type(field("Client ID"), "grasp");
    await type(field("Client secret"), "s3cret");
    await press(button("Add MCP"));
    expect({
      notes: notes(),
      goesTo: goesTo(),
      labels: labels(),
    }).toStrictEqual({
      notes: [changed.message],
      goesTo: undefined,
      labels: ["Server URL"],
    });

    await press(button("Continue"));
    expect({
      asked,
      goesTo: goesTo(),
      id: field("Client ID").value,
      secret: field("Client secret").value,
    }).toStrictEqual({
      asked: [url, url],
      goesTo: "collect.example",
      id: "",
      secret: "",
    });
  });

  it("says the service refused the client that was entered, until it is entered again", async () => {
    await opened({
      check: { ...ready, signIn: "client" },
      adds: [connectionErrors.create("connection.client_refused")],
    });
    await type(field("Server URL"), url, "insertFromPaste");
    await type(field("Client ID"), "grasp");
    await press(button("Add MCP"));
    expect(notes().at(-1)).toBe(
      "The service didn't accept this client ID and secret. Check both at the service, then enter them again."
    );
    await type(field("Client ID"), "grasp-2");
    expect(notes()).toStrictEqual([
      unreviewed,
      "This service needs an app registered for Grasp",
    ]);
  });

  it.each([
    "connection.sign_in_unsupported",
    "connection.client_required",
  ] as const)(
    "asks for a client after all when the server turns Grasp's registration down, saying where it goes by asking it again: %s",
    async (code) => {
      const { asked } = await opened({
        later: { ...ready, tokenHost: "login.granola.ai" },
        adds: [connectionErrors.create(code)],
      });
      await type(field("Server URL"), url, "insertFromPaste");
      await press(button("Add MCP"));
      expect({
        asked,
        notes: notes(),
        name: field("Name").value,
        id: field("Client ID").value,
        goesTo: goesTo(),
      }).toStrictEqual({
        asked: [url, url],
        notes: [unreviewed, "This service needs an app registered for Grasp"],
        name: "Granola",
        id: "",
        goesTo: "login.granola.ai",
      });
    }
  );

  it("asks for no client where the server, asked again, doesn't say where it goes", async () => {
    const gone = connectionErrors.create("connection.server_unreachable");
    await opened({
      later: gone,
      adds: [connectionErrors.create("connection.client_required")],
    });
    await type(field("Server URL"), url, "insertFromPaste");
    await press(button("Add MCP"));
    expect({ notes: notes(), labels: labels() }).toStrictEqual({
      notes: [gone.message],
      labels: ["Server URL"],
    });
  });

  it.each([
    { signIn: "key", note: "This server takes an API key" },
    { signIn: "unsupported", note: "Grasp can't use this server's sign-in" },
  ] as const)(
    "asks for the header a key goes in: $signIn",
    async ({ signIn, note }) => {
      const { sent } = await opened({
        check: {
          name: "Granola",
          signIn,
          tokenHost: null,
          authorizationHost: null,
        },
      });
      await type(field("Server URL"), url, "insertFromPaste");
      expect({ notes: notes(), labels: labels() }).toStrictEqual({
        notes: [unreviewed, note],
        labels: ["Server URL", "Name", "Header name"],
      });
      await type(field("Header name"), "X-API-Key");
      await press(button("Add MCP"));
      expect(sent).toStrictEqual([
        { name: "Granola", url, auth: { kind: "header", header: "X-API-Key" } },
      ]);
    }
  );

  it("lets the admin choose how it signs in where the server doesn't say", async () => {
    const { sent } = await opened({
      check: {
        name: "Granola",
        signIn: "unknown",
        tokenHost: null,
        authorizationHost: null,
      },
    });
    await type(field("Server URL"), url, "insertFromPaste");
    expect(labels()).toStrictEqual(["Server URL", "Name", "Sign-in"]);
    await press(button("Add MCP"));
    await signInWith("API key (HTTP header)");
    await type(field("Header name"), "X-API-Key");
    await press(button("Add MCP"));
    expect(sent).toStrictEqual([
      { name: "Granola", url, auth: { kind: "oauth" } },
      { name: "Granola", url, auth: { kind: "header", header: "X-API-Key" } },
    ]);
  });

  it.each([
    "connection.server_refused",
    "connection.server_unreachable",
    "connection.server_not_mcp",
  ] as const)(
    "says what is wrong with the address until it changes, asking for nothing more: %s",
    async (code) => {
      const refusal = connectionErrors.create(code);
      await opened({ check: refusal });
      await type(field("Server URL"), url);
      await press(button("Continue"));
      expect({ notes: notes(), labels: labels() }).toStrictEqual({
        notes: [refusal.message],
        labels: ["Server URL"],
      });
      await type(field("Server URL"), "https://mcp.example.com/mcp");
      expect(notes()).toStrictEqual([]);
    }
  );

  it.each([
    {
      connector: `mcp_${"0".repeat(32)}`,
      name: "Granola",
      said: "This MCP server is already in Grasp as Granola.",
      open: "Open Granola",
    },
    {
      // A built-in, which nobody added.
      connector: "linear",
      name: "Linear",
      said: "This MCP server is already in Grasp as Linear.",
      open: "Open Linear",
    },
    {
      connector: `mcp_${"0".repeat(32)}`,
      name: undefined,
      said: "This MCP server is already added.",
      open: "Open connector",
    },
  ])(
    "leads to the connector that holds the server already: $open",
    async ({ connector, name, said, open }) => {
      const { at } = await opened({
        check: connectionErrors.create("connection.connector_exists", {
          connector,
          ...(name !== undefined && { name }),
        }),
      });
      await type(field("Server URL"), url, "insertFromPaste");
      expect(notes()).toStrictEqual([said]);

      await press(button(open));
      expect({ at: at(), dialog: dialog() }).toStrictEqual({
        at: `/connectors/connector:${connector}`,
        dialog: null,
      });
    }
  );

  it("keeps saying the server is added already until its address changes", async () => {
    await opened({
      adds: [
        connectionErrors.create("connection.connector_exists", {
          connector: `mcp_${"0".repeat(32)}`,
          name: "Notes",
        }),
      ],
    });
    await type(field("Server URL"), url, "insertFromPaste");
    await press(button("Add MCP"));
    await type(field("Name"), "Meeting notes");
    const named = {
      said: notes().at(-1),
      open: button("Open Notes") !== undefined,
    };
    await type(field("Server URL"), "https://mcp.example.com/mcp");

    expect({ named, moved: button("Open Notes") }).toStrictEqual({
      named: {
        said: "This MCP server is already in Grasp as Notes.",
        open: true,
      },
      moved: undefined,
    });
  });

  it("sends a server in the private company network as one, signing in with a key in a header, and never asks it", async () => {
    const { asked, sent } = await opened();
    await press(button("Advanced options"));
    await press(dialog()?.querySelector('[role="checkbox"]'));
    expect(dialog()?.textContent).toContain(
      "An IP address is safer than a name"
    );

    await type(
      field("Server URL"),
      "http://10.0.0.8:8080/mcp",
      "insertFromPaste"
    );
    await type(field("Name"), "Ledger");
    await type(field("Header name"), "x-api-key");
    await press(button("Add MCP"));
    expect({ asked, sent }).toStrictEqual({
      asked: [],
      sent: [
        {
          name: "Ledger",
          url: "http://10.0.0.8:8080/mcp",
          companyNetwork: true,
          auth: { kind: "header", header: "x-api-key" },
        },
      ],
    });
  });

  it("says a name holds a character that doesn't show, not that it is too long, sending nothing, until the name is typed again", async () => {
    const { sent } = await opened();
    await type(field("Server URL"), url, "insertFromPaste");
    await type(field("Name"), "Lin\u200Bear");
    await press(button("Add MCP"));
    expect(sent).toStrictEqual([]);
    expect(dialog()?.textContent).toContain(
      "The name holds a character that doesn't show"
    );

    await type(field("Name"), "Linear");
    expect(dialog()?.querySelector('[data-variant="destructive"]')).toBeNull();
  });

  it("refuses plain HTTP for a server on the public internet, asking nothing, until the address or how it is reached changes", async () => {
    const { asked, sent } = await opened();
    await type(field("Server URL"), "http://mcp.example.com/mcp");
    await press(button("Continue"));
    expect({ asked, sent }).toStrictEqual({ asked: [], sent: [] });
    expect(dialog()?.textContent).toContain(
      "The address is the server's own https:// URL"
    );

    await type(field("Server URL"), "http://mcp.example.com/v2/mcp");
    expect(dialog()?.querySelector('[data-variant="destructive"]')).toBeNull();

    await press(button("Continue"));
    expect(dialog()?.textContent).toContain(
      "The address is the server's own https:// URL"
    );
    await press(button("Advanced options"));
    await press(dialog()?.querySelector('[role="checkbox"]'));
    expect(dialog()?.querySelector('[data-variant="destructive"]')).toBeNull();
  });
});
