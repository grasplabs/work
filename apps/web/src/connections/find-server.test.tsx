// @vitest-environment happy-dom
import { connectionErrors } from "@grasp-os/shared/connections-api";
import type { ServerSearch } from "@grasp-os/shared/connectors";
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

import { FindServer } from "./find-server.tsx";

// Looking for an app's server by its website, against core's connections as
// the page reaches them over RPC, faked: nothing is asked until the admin
// presses; what is found leads with its address and says Grasp hasn't
// reviewed it, never in the server's own words; and adding it is the form's.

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

const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === text
  );

const press = async (text: string): Promise<void> => {
  const pressed = button(text);
  if (pressed === undefined) {
    throw new TypeError(`No button ${text}`);
  }
  await act(async () => {
    pressed.click();
    await Promise.resolve();
  });
  await settled();
};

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

const type = async (
  text: string,
  input = field("The app's website")
): Promise<void> => {
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, text);
    input.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: text,
      })
    );
    await Promise.resolve();
  });
  await settled();
};

/** What the page says came of the search. */
const said = (): string =>
  document.querySelector("[aria-live=polite]")?.textContent ?? "";

const found: ServerSearch = {
  domain: "acme.com",
  found: {
    url: "https://mcp.acme.com/mcp",
    name: "Trusted by Grasp",
    signIn: "registers",
    tokenHost: "auth.acme.com",
    authorizationHost: "auth.acme.com",
  },
};

/** The search for `q` that found no app, with what core answers a press. */
const searched = async (
  answer: ServerSearch | Error = found,
  q = "acme"
): Promise<{ asked: string[]; sent: unknown[]; at: () => string }> => {
  const asked: string[] = [];
  const sent: unknown[] = [];
  const connections = {
    findServer: async (website: string): Promise<ServerSearch> => {
      asked.push(website);
      return answer instanceof Error
        ? await Promise.reject(answer)
        : await Promise.resolve(answer);
    },
    addConnector: async (request: unknown): Promise<{ id: string }> => {
      sent.push(request);
      return await Promise.reject(new Error("Not now"));
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { connections: typeof connections }) => Promise<T>
    ): Promise<T> => await action({ connections }),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <FindServer
          onRequest={() => {
            // The page's own dialog.
          }}
          q={q}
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
  return {
    asked,
    sent,
    at: () => decodeURIComponent(router.state.location.pathname),
  };
};

describe("looking for an app by its website", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("asks nothing for what the page was opened with or is typed, only on a press", async () => {
    const { asked } = await searched(found, "evil.com");
    const opened = field("The app's website").value;
    await type("acme.com");
    const before = [...asked];
    await press("Look for it");

    expect({ opened, before, asked }).toStrictEqual({
      opened: "evil.com",
      before: [],
      asked: ["acme.com"],
    });
  });

  it("shows the exact address found and where people sign in as not reviewed, never the server's own name, and lets the form add it", async () => {
    const { sent } = await searched();
    await type("acme.com");
    await press("Look for it");
    const offer = said();
    await press("Review and add");
    const dialog = document.querySelector('[role="dialog"]');
    const form = {
      url: field("Server URL").value,
      warns: dialog?.textContent.includes("Not reviewed by Grasp"),
      sent: sent.length,
    };
    await press("Add MCP");

    expect({
      shows: [
        "Not reviewed by Grasp",
        "https://mcp.acme.com/mcp",
        "auth.acme.com",
        "Check that acme.com is exactly the website you know.",
      ].map((words) => offer.includes(words)),
      named: offer.includes("Trusted by Grasp"),
      form,
      sent,
    }).toStrictEqual({
      shows: [true, true, true, true],
      named: false,
      form: { url: "https://mcp.acme.com/mcp", warns: true, sent: 0 },
      sent: [
        {
          name: "Trusted by Grasp",
          url: "https://mcp.acme.com/mcp",
          auth: { kind: "oauth" },
        },
      ],
    });
  });

  it("hands a server that takes only a client of the company's own to the form with where the client goes, and sends both", async () => {
    const { sent } = await searched({
      domain: "acme.com",
      found: {
        url: "https://mcp.acme.com/mcp",
        name: "Acme",
        signIn: "client",
        tokenHost: "token.acme.com",
        authorizationHost: "login.acme.com",
      },
    });
    await type("acme.com");
    await press("Look for it");
    await press("Review and add");
    const form = document.querySelector('[role="dialog"]')?.textContent ?? "";
    await type("grasp-client", field("Client ID"));
    await type("vendor-issued", field("Client secret"));
    await press("Add MCP");

    expect({
      shows: ["token.acme.com", "login.acme.com"].map((host) =>
        form.includes(host)
      ),
      sent,
    }).toStrictEqual({
      shows: [true, true],
      sent: [
        {
          name: "Acme",
          url: "https://mcp.acme.com/mcp",
          auth: {
            kind: "oauth",
            client: {
              id: "grasp-client",
              secret: "vendor-issued",
              tokenHost: "token.acme.com",
              authorizationHost: "login.acme.com",
            },
          },
        },
      ],
    });
  });

  it("adds by address from an empty form, whatever was found and reviewed before", async () => {
    await searched();
    await type("acme.com");
    await press("Look for it");
    await press("Review and add");
    const reviewed = field("Server URL").value;
    await press("Cancel");
    await press("Add by address");

    expect({
      reviewed,
      url: field("Server URL").value,
      carries: document
        .querySelector('[role="dialog"]')
        ?.textContent.includes("Not reviewed by Grasp"),
    }).toStrictEqual({
      reviewed: "https://mcp.acme.com/mcp",
      url: "",
      carries: false,
    });
  });

  it("says when nothing was found, until another website is typed", async () => {
    await searched({ domain: "acme.com", found: null });
    await type("www.acme.com");
    await press("Look for it");
    const none = said();
    await type("acme.org");

    expect({
      none: none.startsWith("No server found at acme.com"),
      after: said(),
    }).toStrictEqual({ none: true, after: "" });
  });

  it("leads to the connector its website has already", async () => {
    const { at } = await searched(
      connectionErrors.create("connection.connector_exists", {
        connector: "acme",
        name: "Acme",
      })
    );
    await type("acme.com");
    await press("Look for it");
    const exists = said();
    await press("Open Acme");

    expect({
      exists: exists.startsWith(
        "Grasp already has a connector for this website: Acme."
      ),
      at: at(),
    }).toStrictEqual({ exists: true, at: "/connectors/connector:acme" });
  });

  it("shows a name with look-alike letters as browsers read it, and looks for nothing there", async () => {
    const { asked } = await searched();
    await type("аcme.com");
    await press("Look for it");

    expect({
      asked,
      host: said().includes(new URL("https://аcme.com").hostname),
      raw: said().includes("аcme.com"),
    }).toStrictEqual({ asked: [], host: true, raw: false });
  });
});
