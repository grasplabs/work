// @vitest-environment happy-dom
import { connectionErrors } from "@grasp-os/shared/connect";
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

import { AddConnector } from "./add-connector.tsx";

// Adding a custom MCP against core's connections as the page reaches them
// over RPC, faked: a server in the company network is sent as one, with a
// key in a header, plain HTTP is refused for any other before it reaches
// core, what few servers need is folded away until it is wanted, and a
// server that is added already leads to the connector that holds it.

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

/**
 * The dialog open, recording what adding sends to core, which refuses it
 * with `refusal`, and where the page is.
 */
const opened = async (
  refusal: Error = new Error("Not now")
): Promise<{ sent: unknown[]; at: () => string }> => {
  const sent: unknown[] = [];
  const connections = {
    addConnector: async (request: unknown): Promise<{ id: string }> => {
      sent.push(request);
      // Refused, so the dialog stays open for the test to read.
      return await Promise.reject(refusal);
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { connections: typeof connections }) => Promise<T>
    ): Promise<T> => await action({ connections }),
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

/** Types `text` into `input`, as a person would. */
const type = async (input: HTMLInputElement, text: string): Promise<void> => {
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

/** Whether what Advanced options folds away shows. */
const advancedOpen = (): boolean =>
  button("Advanced options")?.getAttribute("aria-expanded") === "true";

describe("adding a custom MCP", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("asks for a name, a URL and a sign-in, the rest folded away until it is opened", async () => {
    await opened();
    const labels = [...(dialog()?.querySelectorAll("label") ?? [])]
      .filter((label) => label.closest("[hidden]") === null)
      .map((label) => label.textContent?.trim());

    expect({
      title: dialog()?.querySelector("h2")?.textContent,
      labels,
      advanced: advancedOpen(),
    }).toStrictEqual({
      title: "Add a custom MCP",
      labels: ["Name", "Server URL", "Sign-in"],
      advanced: false,
    });

    await press(button("Advanced options"));
    expect(advancedOpen()).toBeTruthy();
    expect(field("Client ID (optional)").closest("[hidden]")).toBeNull();
  });

  it("sends the header an API key goes in, and the client a vendor issued for OAuth", async () => {
    const { sent } = await opened();
    await type(field("Name"), "Granola");
    await type(field("Server URL"), "https://mcp.granola.ai/mcp");
    expect(dialog()?.textContent).toContain(
      "People sign in with their own account at the service."
    );
    await press(button("Advanced options"));
    await type(field("Client ID (optional)"), "grasp");
    await type(field("Client secret (optional)"), "s3cret");
    expect(dialog()?.textContent).toContain("Redirect URL");
    await press(button("Add MCP"));

    await signInWith("API key (HTTP header)");
    expect(dialog()?.textContent).toContain(
      "Send a static API key or Bearer token in an HTTP header."
    );
    expect(dialog()?.textContent).not.toContain("Client ID (optional)");
    await type(field("Header name"), "X-API-Key");
    await press(button("Add MCP"));

    const server = { name: "Granola", url: "https://mcp.granola.ai/mcp" };
    expect(sent).toStrictEqual([
      {
        ...server,
        auth: { kind: "oauth", client: { id: "grasp", secret: "s3cret" } },
      },
      { ...server, auth: { kind: "header", header: "X-API-Key" } },
    ]);
  });

  it("opens Advanced options when the client ID there is what is missing: a secret without one, or a server that registers none", async () => {
    const { sent } = await opened(
      connectionErrors.create("connection.client_required")
    );
    await type(field("Name"), "Granola");
    await type(field("Server URL"), "https://mcp.granola.ai/mcp");
    await press(button("Add MCP"));
    const asked = { advanced: advancedOpen(), sent: sent.length };

    await type(field("Client secret (optional)"), "s3cret");
    await press(button("Advanced options"));
    const folded = advancedOpen();
    await press(button("Add MCP"));

    expect({
      asked,
      folded,
      advanced: advancedOpen(),
      sent: sent.length,
      said: dialog()?.querySelector('[role="alert"]')?.textContent,
    }).toStrictEqual({
      asked: { advanced: true, sent: 1 },
      folded: false,
      advanced: true,
      sent: 1,
      said: "Enter a client ID of at most 512 characters. Its secret is at most 4,096.",
    });
  });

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
      const { at } = await opened(
        connectionErrors.create("connection.connector_exists", {
          connector,
          ...(name !== undefined && { name }),
        })
      );
      await type(field("Name"), "Notes");
      await type(field("Server URL"), "https://mcp.granola.ai/mcp");
      await press(button("Add MCP"));
      expect(
        dialog()?.querySelector('[role="alert"] [data-slot="alert-title"]')
          ?.textContent
      ).toBe(said);

      await press(button(open));
      expect({ at: at(), dialog: dialog() }).toStrictEqual({
        at: `/connectors/connector:${connector}`,
        dialog: null,
      });
    }
  );

  it("sends a server in the private company network as one, signing in with a key in a header", async () => {
    const { sent } = await opened();
    await press(button("Advanced options"));
    await press(dialog()?.querySelector('[role="checkbox"]'));
    expect(dialog()?.textContent).not.toContain("Sign-in");
    expect(dialog()?.textContent).toContain(
      "An IP address is safer than a name"
    );

    await type(field("Name"), "Ledger");
    await type(field("Server URL"), "http://10.0.0.8:8080/mcp");
    await type(field("Header name"), "x-api-key");
    await press(button("Add MCP"));
    expect(sent).toStrictEqual([
      {
        name: "Ledger",
        url: "http://10.0.0.8:8080/mcp",
        companyNetwork: true,
        auth: { kind: "header", header: "x-api-key" },
      },
    ]);
  });

  it("says a name holds a character that doesn't show, not that it is too long, sending nothing, until the name is typed again", async () => {
    const { sent } = await opened();
    await type(field("Name"), "Lin\u200Bear");
    await type(field("Server URL"), "https://mcp.example.com/mcp");
    await press(button("Add MCP"));
    expect(sent).toStrictEqual([]);
    expect(dialog()?.textContent).toContain(
      "The name holds a character that doesn't show"
    );

    await type(field("Name"), "Linear");
    expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
  });

  it("refuses plain HTTP for a server on the public internet, sending nothing, until the address or how it is reached changes", async () => {
    const { sent } = await opened();
    await type(field("Name"), "Ledger");
    await type(field("Server URL"), "http://mcp.example.com/mcp");
    await press(button("Add MCP"));
    expect(sent).toStrictEqual([]);
    expect(dialog()?.textContent).toContain(
      "The address is the server's own https:// URL"
    );

    await type(field("Server URL"), "http://mcp.example.com/v2/mcp");
    expect(dialog()?.querySelector('[role="alert"]')).toBeNull();

    await press(button("Add MCP"));
    expect(dialog()?.textContent).toContain(
      "The address is the server's own https:// URL"
    );
    await press(button("Advanced options"));
    await press(dialog()?.querySelector('[role="checkbox"]'));
    expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([
    connectionErrors.create("connection.client_required"),
    connectionErrors.create("connection.connector_exists", {
      connector: `mcp_${"0".repeat(32)}`,
    }),
  ])(
    "forgets core's refusal once the address changes: $code",
    async (refusal) => {
      const { sent } = await opened(refusal);
      await type(field("Name"), "Ledger");
      await type(field("Server URL"), "https://mcp.example.com/mcp");
      await press(button("Add MCP"));
      expect(sent).toHaveLength(1);
      expect(dialog()?.querySelector('[role="alert"]')).not.toBeNull();

      await type(field("Server URL"), "https://mcp.example.com/v2/mcp");
      expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
    }
  );
});
