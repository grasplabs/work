// @vitest-environment happy-dom
import type { ChatMessage } from "@grasp-os/shared/chat";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import type { ChatConnectionProposal } from "@grasp-os/shared/connector-catalog";
import type { ServerCheck } from "@grasp-os/shared/connectors";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ChatThread } from "../thread/thread.tsx";
import { ConnectorProposalCard } from "./connector-proposal-card.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

Reflect.set(window, "matchMedia", (query: string) => ({
  matches: query.includes("reduce"),
  media: query,
  onchange: null,
  addEventListener: () => {
    // No media changes in tests.
  },
  removeEventListener: () => {
    // No media changes in tests.
  },
  dispatchEvent: () => false,
}));

let root: Root | undefined;

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === text
  );

const link = (text: string): HTMLAnchorElement | undefined =>
  [...document.querySelectorAll("a")].find(
    (each) =>
      each.getAttribute("aria-label") === text ||
      each.textContent?.trim() === text
  );

/** The text field labelled `label`. */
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

/** Whether what Advanced options folds away shows. */
const advancedOpen = (): boolean =>
  button("Advanced options")?.getAttribute("aria-expanded") === "true";

const renderCard = async (
  proposal: ChatConnectionProposal,
  addConnector?: (request: unknown) => Promise<{ id: string }>,
  signIn: ServerCheck["signIn"] = "registers"
) => {
  const sent: unknown[] = [];
  const asked: string[] = [];
  const connections = {
    checkServer: async (url: string): Promise<ServerCheck> => {
      asked.push(url);
      const host =
        signIn === "registers" || signIn === "client"
          ? "auth.granola.ai"
          : null;
      return await Promise.resolve({
        name: "Its own name",
        signIn,
        tokenHost: host,
        authorizationHost: host,
      });
    },
    addConnector: async (request: unknown): Promise<{ id: string }> => {
      sent.push(request);
      return addConnector === undefined
        ? await Promise.resolve({ id: "mcp_0123456789abcdef0123456789abcdef" })
        : await addConnector(request);
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { connections: typeof connections }) => Promise<T>
    ): Promise<T> => await action({ connections }),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <ConnectorProposalCard proposal={proposal} />,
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
  if (proposal.kind === "add_mcp") {
    act(() => {
      button("Review")?.click();
    });
    await settled();
  }
  return { asked, sent, router };
};

describe(ConnectorProposalCard, () => {
  afterEach(() => {
    if (root !== undefined) {
      act(() => {
        root?.unmount();
      });
      root = undefined;
    }
    document.body.innerHTML = "";
  });

  it("discards edits on Cancel and lets the person review the original server again", async () => {
    const { asked, sent } = await renderCard(
      {
        kind: "add_mcp",
        name: "Granola",
        url: "https://mcp.granola.ai/mcp",
        auth: { kind: "oauth" },
      },
      undefined,
      "client"
    );
    await type(field("Server URL"), "https://other.example/mcp");
    act(() => {
      button("Add MCP")?.click();
    });
    await settled();
    await type(field("Client secret"), "vendor-issued");
    act(() => {
      button("Cancel")?.click();
    });
    await settled();
    act(() => {
      button("Review")?.click();
    });
    await settled();
    expect(field("Server URL").value).toBe("https://mcp.granola.ai/mcp");
    act(() => {
      button("Add MCP")?.click();
    });
    await settled();
    expect(asked).toStrictEqual([
      "https://other.example/mcp",
      "https://mcp.granola.ai/mcp",
    ]);
    expect(field("Client secret").value).toBe("");
    expect(sent).toStrictEqual([]);
  });

  it("shows the name and the server URL for add_mcp, adds it on one click where the server takes Grasp as it is, and flips to Connect link", async () => {
    const { asked, sent } = await renderCard({
      kind: "add_mcp",
      name: "Granola",
      url: "https://mcp.granola.ai/mcp",
      auth: { kind: "oauth" },
    });

    const submit = button("Add MCP");
    expect({
      name: field("Name").value,
      url: field("Server URL").value,
      // Beside the button itself, whose first press may add it already.
      warned: submit
        ?.closest('[role="dialog"]')
        ?.textContent.includes("Not reviewed by Grasp"),
      askedBefore: [...asked],
      sentBefore: [...sent],
      hasSubmit: submit !== undefined,
    }).toStrictEqual({
      name: "Granola",
      url: "https://mcp.granola.ai/mcp",
      warned: true,
      askedBefore: [],
      sentBefore: [],
      hasSubmit: true,
    });

    await act(async () => {
      submit?.click();
      await Promise.resolve();
    });
    await settled();

    const connectLink = link("Connect Granola");
    expect({
      sent,
      added: document.body.textContent?.includes("Added"),
      href: decodeURIComponent(connectLink?.getAttribute("href") ?? ""),
    }).toStrictEqual({
      sent: [
        {
          name: "Granola",
          url: "https://mcp.granola.ai/mcp",
          auth: { kind: "oauth" },
        },
      ],
      added: true,
      href: "/connectors/connector:mcp_0123456789abcdef0123456789abcdef",
    });
  });

  it("asks for the client once the server says it needs one, and sends what the admin types, under the proposed name", async () => {
    const { sent } = await renderCard(
      {
        kind: "add_mcp",
        name: "Granola",
        url: "https://mcp.granola.ai/mcp",
        auth: { kind: "oauth" },
      },
      undefined,
      "client"
    );
    await act(async () => {
      button("Add MCP")?.click();
      await Promise.resolve();
    });
    await settled();
    expect(sent).toStrictEqual([]);

    await type(field("Client ID"), "grasp-client");
    await type(field("Client secret"), "vendor-issued");
    await act(async () => {
      button("Add MCP")?.click();
      await Promise.resolve();
    });
    await settled();

    expect(sent).toStrictEqual([
      {
        name: "Granola",
        url: "https://mcp.granola.ai/mcp",
        auth: {
          kind: "oauth",
          client: {
            id: "grasp-client",
            secret: "vendor-issued",
            tokenHost: "auth.granola.ai",
            authorizationHost: "auth.granola.ai",
          },
        },
      },
    ]);
  });

  it("shows the client ID a proposal fills in, with the redirect URL to register, and sends it as it stands once the admin saw where it goes", async () => {
    const { asked, sent } = await renderCard({
      kind: "add_mcp",
      name: "Granola",
      url: "https://mcp.granola.ai/mcp",
      auth: { kind: "oauth", clientId: "grasp-client" },
    });
    expect(field("Client ID").value).toBe("grasp-client");
    expect(document.body.textContent).toContain("Redirect URL");
    await act(async () => {
      button("Add MCP")?.click();
      await Promise.resolve();
    });
    await settled();
    expect({
      sent: [...sent],
      named: document.body.textContent?.includes("auth.granola.ai"),
      id: field("Client ID").value,
    }).toStrictEqual({ sent: [], named: true, id: "grasp-client" });
    await act(async () => {
      button("Add MCP")?.click();
      await Promise.resolve();
    });
    await settled();

    expect({ asked, sent }).toStrictEqual({
      asked: ["https://mcp.granola.ai/mcp"],
      sent: [
        {
          name: "Granola",
          url: "https://mcp.granola.ai/mcp",
          auth: {
            kind: "oauth",
            client: {
              id: "grasp-client",
              tokenHost: "auth.granola.ai",
              authorizationHost: "auth.granola.ai",
            },
          },
        },
      ],
    });
  });

  it.each([
    { fills: "nothing", proposed: { auth: { kind: "oauth" } }, open: false },
    {
      fills: "the company network",
      proposed: {
        companyNetwork: true,
        auth: { kind: "header", header: "x-api-key" },
      },
      open: true,
    },
  ] as const)(
    "folds the advanced options away only where the proposal fills in none there: $fills",
    async ({ proposed, open }) => {
      await renderCard({
        kind: "add_mcp",
        name: "Granola",
        url: "https://mcp.granola.ai/mcp",
        ...proposed,
      });
      expect(advancedOpen()).toBe(open);
    }
  );

  it("opens the connector that holds the server already", async () => {
    const connector = `mcp_${"0".repeat(32)}`;
    const { router } = await renderCard(
      {
        kind: "add_mcp",
        name: "Notes",
        url: "https://mcp.granola.ai/mcp",
        auth: { kind: "oauth" },
      },
      async () =>
        await Promise.reject(
          connectionErrors.create("connection.connector_exists", {
            connector,
            name: "Granola",
          })
        )
    );
    await act(async () => {
      button("Add MCP")?.click();
      await Promise.resolve();
    });
    await settled();
    expect(document.body.textContent).toContain(
      "This MCP server is already in Grasp as Granola."
    );

    await act(async () => {
      button("Open Granola")?.click();
      await Promise.resolve();
    });
    await settled();
    expect(decodeURIComponent(router.state.location.pathname)).toBe(
      `/connectors/connector:${connector}`
    );
  });

  it("shows errors cleanly and lets the admin retry after a failure", async () => {
    let attempts = 0;
    const { sent } = await renderCard(
      {
        kind: "add_mcp",
        name: "Internal MCP",
        url: "https://mcp.internal.example/mcp",
        auth: { kind: "header", header: "x-api-key" },
      },
      async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("Server unreachable");
        }
        return await Promise.resolve({
          id: "mcp_fedcba9876543210fedcba9876543210",
        });
      }
    );

    await act(async () => {
      button("Add MCP")?.click();
      await Promise.resolve();
    });
    await settled();

    expect(
      document.querySelector('[data-variant="destructive"]')
    ).not.toBeNull();
    expect(sent).toHaveLength(1);

    await act(async () => {
      button("Add MCP")?.click();
      await Promise.resolve();
    });
    await settled();

    expect(sent).toHaveLength(2);
    expect(sent[0]).toStrictEqual({
      name: "Internal MCP",
      url: "https://mcp.internal.example/mcp",
      auth: { kind: "header", header: "x-api-key" },
    });
    expect(
      decodeURIComponent(
        link("Connect Internal MCP")?.getAttribute("href") ?? ""
      )
    ).toBe("/connectors/connector:mcp_fedcba9876543210fedcba9876543210");
  });

  it("links directly to the existing connector when already in the catalog", async () => {
    await renderCard({
      kind: "existing_mcp",
      id: "granola",
      name: "Granola",
      url: "https://mcp.granola.ai/mcp",
      offered: true,
      connected: false,
    });

    expect(document.body.textContent).toContain("Granola is already added");
    expect(document.body.textContent).toContain("https://mcp.granola.ai/mcp");
    const connectLink = link("Connect Granola");
    expect(connectLink?.textContent?.trim()).toBe("Connect");
    expect(decodeURIComponent(connectLink?.getAttribute("href") ?? "")).toBe(
      "/connectors/connector:granola"
    );
  });

  it("shows the catalog tagline and concise Connect action for built-in apps", async () => {
    await renderCard({
      kind: "connect_app",
      source: "native",
      id: "microsoft",
      name: "Microsoft 365",
      offered: true,
      connected: false,
      canConnect: true,
    });

    expect(document.body.textContent).toContain("Microsoft 365");
    expect(document.body.textContent).toContain(
      "Outlook email and calendar, OneDrive and SharePoint files"
    );
    const connectLink = link("Connect Microsoft 365");
    expect(connectLink?.textContent?.trim()).toBe("Connect");
    expect(decodeURIComponent(connectLink?.getAttribute("href") ?? "")).toBe(
      "/connectors/native:microsoft"
    );
  });

  it("renders a card for each app of a connect_one_of proposal, each to its own page", async () => {
    const app = {
      kind: "connect_app",
      source: "native",
      offered: true,
      connected: false,
      canConnect: true,
    } as const;
    await renderCard({
      kind: "connect_one_of",
      apps: [
        { ...app, id: "microsoft", name: "Microsoft 365" },
        { ...app, id: "google", name: "Google Workspace" },
      ],
    });

    expect(
      ["Connect Microsoft 365", "Connect Google Workspace"].map((name) =>
        decodeURIComponent(link(name)?.getAttribute("href") ?? "")
      )
    ).toStrictEqual([
      "/connectors/native:microsoft",
      "/connectors/native:google",
    ]);
  });

  it("renders a connect_app card inline inside ChatThread", async () => {
    const at = "2026-12-15T10:00:00.000Z";
    const messages: ChatMessage[] = [
      { id: 1, role: "user", text: "Connect Linear", at },
      {
        id: 2,
        role: "assistant",
        text: "Click below to connect Linear.",
        code: [],
        tools: [
          {
            callId: "call-connect",
            tool: "proposeConnectApp",
            codeBefore: 0,
            input: { app: "Linear" },
          },
        ],
        end: "done",
        at,
      },
      {
        id: 3,
        role: "result",
        callId: "call-connect",
        text: "Prepared a card to connect Linear.",
        failed: false,
        at,
        connectorProposal: {
          kind: "connect_app",
          source: "connector",
          id: "linear",
          name: "Linear",
          offered: true,
          connected: false,
          canConnect: true,
        },
      },
    ];
    const core = {
      withSession: async <T,>(
        action: (session: {
          connections: {
            catalog: () => Promise<{ entries: never[] }>;
            list: () => Promise<never[]>;
          };
        }) => Promise<T>
      ): Promise<T> =>
        await action({
          connections: {
            catalog: async () => await Promise.resolve({ entries: [] }),
            list: async () => await Promise.resolve([]),
          },
        }),
    };
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <ChatThread
            chatId="chat-1"
            held={new Map()}
            loaded
            messages={messages}
            onRetry={() => {
              // No retry in test.
            }}
            partial={null}
            running={false}
            sourceNames={new Map()}
            tools={[]}
          />
        ),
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

    expect(
      decodeURIComponent(link("Connect Linear")?.getAttribute("href") ?? "")
    ).toBe("/connectors/connector:linear");
  });
});
