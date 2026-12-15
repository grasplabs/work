// @vitest-environment happy-dom
import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatConnectionProposal } from "@grasp-os/shared/connect";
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

import { ConnectorProposalCard } from "./connector-proposal-card.tsx";
import { ChatThread } from "./thread.tsx";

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
    (each) => each.textContent?.trim() === text
  );

const renderCard = async (
  proposal: ChatConnectionProposal,
  addConnector?: (request: unknown) => Promise<{ id: string }>
) => {
  const sent: unknown[] = [];
  const connections = {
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
  return { sent, router };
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

  it("shows Name, Server URL and sign-in method for add_mcp, calls addConnector on click, and flips to Connect link", async () => {
    const { sent } = await renderCard({
      kind: "add_mcp",
      name: "Granola",
      url: "https://mcp.granola.ai/mcp",
      auth: { kind: "oauth" },
    });

    const inputs = [...document.querySelectorAll("input")];
    const submit = button("Add MCP");
    expect({
      values: inputs.map((input) => input.value),
      hasOAuth: document.body.textContent?.includes(
        "People sign in at the server"
      ),
      sentBefore: sent,
      hasSubmit: submit !== undefined,
    }).toStrictEqual({
      values: ["Granola", "https://mcp.granola.ai/mcp"],
      hasOAuth: true,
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

    expect(document.querySelector('[role="alert"]')).not.toBeNull();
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
    expect(
      decodeURIComponent(link("Open & connect")?.getAttribute("href") ?? "")
    ).toBe("/connectors/connector:granola");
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
