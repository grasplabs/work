// @vitest-environment happy-dom
import type {
  EventSource,
  EventSourceDelivery,
} from "@grasp-os/shared/event-sources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { Loaded } from "../load-from-core.tsx";
import { Route } from "../routes/_shell.workflows.webhooks.tsx";
import { EventSourcesSettings } from "./event-sources.tsx";

// Workflows › Webhooks, against core's workflowResources.sources
// and audit log as the page reaches them over RPC, faked: a source's URL
// is copied from its row; a new source's secret, and a rotated one, show
// once with how a sender signs, and never again once closed; rotating,
// revoking and deleting happen only once confirmed, and a refusal is said
// in the row; a source opens with the workflows it starts and the runs it
// started; the page itself opens in one read of core.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await Route.options.component?.preload?.();

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

const secret = "whsec_c2hvd24tb25seS1vbmNl";

/** A start the audit log keeps of `workflow`, by source `source`: what the page reads of it. */
const started = (source: string, workflow: string) => ({
  receivedAt: "2026-11-17T10:00:00.000Z",
  event: {
    target: { type: "workflow_resource", id: workflow },
    detail: { source },
  },
});

const shop: EventSource = {
  id: "source-shop",
  name: "Shop system",
  createdAt: "2026-10-01T09:00:00.000Z",
  createdBy: "admin",
  delivery: { token: "token-0b7c", secret: "active" },
  activity: { lastEventAt: null, acceptedLastDay: 0, refusedLastDay: 0 },
  workflows: [],
};

/** A delivery the shop's source accepted. */
const paid: EventSourceDelivery = {
  id: "delivery-1",
  receivedAt: "2026-10-02T09:00:00.000Z",
  type: "payment.paid",
  test: false,
  triggersStarted: 1,
  payloadHeld: true,
};

/**
 * The page listing `listed`, its changes failing when `fails`, and every
 * read of the list after the first refused when `readsFail`, as its
 * route reads it again after each change: what core was asked. A new
 * source is answered only once `created`, called for each, settles.
 */
const shown = async (
  listed: readonly EventSource[] = [shop],
  fails = false,
  readsFail = false,
  created: (name: string) => Promise<unknown> = async () => {
    await Promise.resolve();
  }
): Promise<unknown[]> => {
  const asked: unknown[] = [];
  const answer = async <T,>(call: unknown, value: T): Promise<T> => {
    await Promise.resolve();
    asked.push(call);
    if (fails) {
      throw new Error("Core couldn't make the change.");
    }
    return value;
  };
  const sources = {
    create: async (input: { name: string }) => {
      await created(input.name);
      return await answer({ create: input }, { source: shop, secret });
    },
    rotateSecret: async (id: string) =>
      await answer(
        { rotateSecret: id },
        { source: shop, secret: `${secret}-rotated` }
      ),
    revokeSecret: async (id: string) =>
      await answer({ revokeSecret: id }, shop),
    delete: async (id: string) => {
      await answer({ delete: id }, null);
    },
    refusals: async (id: string) =>
      await answer({ refusals: id }, [
        {
          reason: "signature" as const,
          lastDay: 3,
          lastWeek: 3,
          lastAt: "2026-10-02T08:00:00.000Z",
        },
      ]),
    deliveries: async (id: string, page?: string) =>
      await answer(
        { deliveries: id, page },
        { deliveries: [paid], next: null }
      ),
    delivery: async (id: string, deliveryId: string) =>
      await answer(
        { delivery: [id, deliveryId] },
        { ...paid, payload: { invoice: "INV-42" } }
      ),
    sendTest: async (id: string, input: unknown) =>
      await answer(
        { sendTest: [id, input] },
        {
          delivery: { ...paid, id: "delivery-test", test: true },
          matched: [
            {
              id: "trigger-1",
              type: "payment.paid",
              enabled: true,
              start: "active" as const,
              workflow: { id: "workflow-1", name: "Book a payment" },
            },
            {
              id: "trigger-2",
              type: "payment.paid",
              enabled: true,
              start: "requested" as const,
              workflow: { id: "workflow-2", name: "Thank the payer" },
            },
          ],
        }
      ),
  };
  // The log holds one start of the shop's workflow, and one of another source's.
  const audit = {
    search: async () =>
      await Promise.resolve({
        records: [
          started(shop.id, "wf-invoices"),
          started("source-other", "wf-other"),
        ],
        next: null,
      }),
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: { sources: typeof sources };
        audit: typeof audit;
      }) => Promise<T>
    ): Promise<T> => await action({ workflowResources: { sources }, audit }),
  };
  let reads = 0;
  const read = async (): Promise<Loaded<readonly EventSource[]>> => {
    await Promise.resolve();
    reads += 1;
    return readsFail && reads > 1
      ? { state: "refused", message: "Core refused the read." }
      : { state: "ready", data: listed };
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    loader: read,
  });
  const Settings = () => <EventSourcesSettings page={page.useLoaderData()} />;
  page.update({ component: Settings });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
    context: { core },
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
    await settled();
  });
  return asked;
};

/** An element's words as people get them: not the ones it hides from them. */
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

/** The buttons whose words are `text`. */
const buttons = (text: string): HTMLButtonElement[] =>
  [...document.querySelectorAll("button")].filter(
    (each) => wordsOf(each) === text
  );

/** The delivery's payload as the page shows it once asked for. */
const payloadShown = '"invoice": "INV-42"';

/** The button named `name`, by its label. */
const named = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.getAttribute("aria-label") === name
  );

/** The items of an open menu whose words are `text`. */
const menuItems = (text: string): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter(
    (each) => wordsOf(each) === text
  );

/** Opens source `name`'s menu, and chooses its item `text`. */
const choose = async (name: string, text: string): Promise<void> => {
  await act(async () => {
    named(`More for ${name}`)?.click();
    await settled();
  });
  await act(async () => {
    menuItems(text)[0]?.click();
    await settled();
  });
};

/** Opens the dialog for a new source. */
const openAdd = async (): Promise<void> => {
  await act(async () => {
    buttons("Add a webhook")[0]?.click();
    await settled();
  });
};

/** Presses the `index`th button whose text is `text`, and lets it settle. */
const press = async (text: string, index = 0): Promise<void> => {
  await act(async () => {
    buttons(text)[index]?.click();
    await settled();
  });
};

/** The value shown beside the copy button named `name`, if there is one. */
const copyValue = (name: string): string | undefined =>
  named(name)
    ?.closest('[data-slot="snippet"]')
    ?.querySelector('[data-slot="snippet-value"]')?.textContent ?? undefined;

/** Types `value` into the new source's name, as React hears a person do it. */
const typeName = async (value: string): Promise<void> => {
  await act(async () => {
    const found = document.querySelector<HTMLInputElement>("form input");
    if (found !== null) {
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(found, value);
      found.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await settled();
  });
};

/** Submits the new source's form. */
const submit = async (): Promise<void> => {
  await act(async () => {
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settled();
  });
};

describe("the Webhooks page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("copies a source's URL from its row", async () => {
    await shown();
    await act(async () => {
      named("Copy the URL of Shop system")?.click();
      await settled();
    });

    await expect(navigator.clipboard.readText()).resolves.toBe(
      `${globalThis.location.origin}/api/hooks/token-0b7c`
    );
  });

  it("adds a source in a dialog by the name typed, trimmed, and shows its URL and secret once, with how a sender signs, never again once closed", async () => {
    const asked = await shown([]);
    await openAdd();
    await typeName("  Stripe ");
    await submit();
    const shownOnce = copyValue("Copy the secret");
    const warned = document.body.textContent.includes(
      "it won't be shown again"
    );
    const signing =
      document.body.textContent.includes("webhook-signature: v1,") &&
      document.body.textContent.includes(secret);
    await press("Done");

    expect({
      asked,
      shownOnce,
      warned,
      signing,
      afterClosing: copyValue("Copy the secret"),
    }).toStrictEqual({
      asked: [{ create: { name: "Stripe" } }],
      shownOnce: secret,
      warned: true,
      signing: true,
      afterClosing: undefined,
    });
  });

  it("asks for a source afresh after one was refused and its form closed", async () => {
    await shown([], true);
    await openAdd();
    await typeName("Stripe");
    await submit();
    const refused = document.querySelector("form")?.textContent;
    await press("Cancel");
    await openAdd();

    expect({
      refused: refused?.includes("Core couldn't make the change."),
      again: document.querySelector("form")?.textContent,
      name: document.querySelector<HTMLInputElement>("form input")?.value,
    }).toStrictEqual({ refused: true, again: "Name", name: "" });
  });

  it("shows a new source's secret only in the form that asked for it: never in one opened after that form was closed", async () => {
    const answered = Promise.withResolvers<boolean>();
    await shown([], false, false, async () => await answered.promise);
    await openAdd();
    await typeName("Stripe");
    await submit();
    await press("Cancel");
    answered.resolve(true);
    await act(async () => {
      await settled();
    });
    await openAdd();

    expect({
      secret: copyValue("Copy the secret"),
      inPage: document.body.textContent.includes(secret),
      asksName: document.querySelector("form input") !== null,
    }).toStrictEqual({ secret: undefined, inPage: false, asksName: true });
  });

  it("keeps a new source's secret shown when one asked for in a form closed since is answered after it", async () => {
    const stripe = Promise.withResolvers<boolean>();
    await shown([], false, false, async (name) => {
      await (name === "Stripe" ? stripe.promise : Promise.resolve());
    });
    await openAdd();
    await typeName("Stripe");
    await submit();
    await press("Cancel");
    await openAdd();
    await typeName("Mollie");
    await submit();
    stripe.resolve(true);
    await act(async () => {
      await settled();
    });

    expect(copyValue("Copy the secret")).toBe(secret);
  });

  it("starts the next new source without why one asked for in a form closed since was refused", async () => {
    const answered = Promise.withResolvers<boolean>();
    await shown([], true, false, async () => await answered.promise);
    await openAdd();
    await typeName("Stripe");
    await submit();
    await press("Cancel");
    await openAdd();
    answered.resolve(true);
    await act(async () => {
      await settled();
    });
    const input = document.querySelector<HTMLInputElement>("form input");

    expect({
      name: input?.value,
      refused: document.body.textContent.includes(
        "Core couldn't make the change."
      ),
    }).toStrictEqual({ name: "", refused: false });
  });

  it("keeps a new source's secret shown when reading the list again after it fails, and says why in the list's place", async () => {
    await shown([], false, true);
    await openAdd();
    await typeName("Stripe");
    await submit();

    expect({
      secret: copyValue("Copy the secret"),
      said: document.body.textContent.includes("Core refused the read."),
    }).toStrictEqual({ secret, said: true });
  });

  it("rotates a secret only once confirmed, and shows the new one once", async () => {
    const asked = await shown();
    await choose("Shop system", "Rotate the secret");
    const beforeConfirming = asked.length;
    await press("Rotate");

    expect({
      beforeConfirming,
      asked,
      shown: copyValue("Copy the secret"),
    }).toStrictEqual({
      beforeConfirming: 0,
      asked: [{ rotateSecret: shop.id }],
      shown: `${secret}-rotated`,
    });
  });

  it("revokes a secret and deletes a source only once confirmed", async () => {
    const asked = await shown();
    await choose("Shop system", "Revoke the secret");
    await press("Revoke");
    await choose("Shop system", "Delete");
    const beforeDeleting = asked.length;
    await press("Delete the webhook");

    expect({ beforeDeleting, asked }).toStrictEqual({
      beforeDeleting: 1,
      asked: [{ revokeSecret: shop.id }, { delete: shop.id }],
    });
  });

  it("says a revoked secret takes nothing, offering a new one and no revoke", async () => {
    await shown([
      { ...shop, delivery: { token: "token-0b7c", secret: "revoked" } },
    ]);
    await act(async () => {
      named("More for Shop system")?.click();
      await settled();
    });

    expect({
      revoked: document.body.textContent.includes("Secret revoked"),
      newOne: menuItems("Make a new secret").length,
      revoke: menuItems("Revoke the secret").length,
    }).toStrictEqual({ revoked: true, newOne: 1, revoke: 0 });
  });

  it("closes the confirmation and says why in the row when a change fails, showing no secret", async () => {
    await shown([shop], true);
    await choose("Shop system", "Rotate the secret");
    await press("Rotate");

    expect({
      confirming: buttons("Rotate").length,
      said: document.body.textContent.includes(
        "Core couldn't make the change."
      ),
      secret: copyValue("Copy the secret"),
    }).toStrictEqual({ confirming: 0, said: true, secret: undefined });
  });

  it("opens a source with the workflows it starts and the runs it started", async () => {
    await shown([
      { ...shop, workflows: [{ id: "wf-invoices", name: "Invoice check" }] },
    ]);
    const said = document.body.textContent.includes("Starts 1 workflow");
    await act(async () => {
      named("Details of Shop system")?.click();
      await settled();
    });

    // The workflow it starts, and the run it started: each opens the workflow.
    // Each names the workflow first; the run says when after it.
    const links = [...document.querySelectorAll("button")]
      .map((button) => wordsOf(button))
      .filter((words) => words.startsWith("Invoice check"))
      .map((words) => words.slice(0, "Invoice check".length));
    expect({ said, links }).toStrictEqual({
      said: true,
      // The workflow it starts, then its run: none of the other source's.
      links: ["Invoice check", "Invoice check"],
    });
  });

  it("says what a source received lately, and reads its events, a payload and a test's matches only as each is asked for, saying which matched trigger would start and which is held", async () => {
    const asked = await shown([
      {
        ...shop,
        activity: {
          lastEventAt: "2026-10-02T09:00:00.000Z",
          acceptedLastDay: 4,
          refusedLastDay: 3,
        },
      },
    ]);
    // What it received stands in the source opened beside the list.
    await act(async () => {
      named("Details of Shop system")?.click();
      await settled();
    });
    const closed = document.body.textContent;
    const askedClosed = asked.length;
    await press("Show events");
    const opened = document.body.textContent;
    const askedOpened = [...asked];
    await press("Show contents");
    const withPayload = document.body.textContent;
    await typeName("payment.paid");
    await submit();

    expect({
      summary:
        closed.includes("4 events accepted in the last 24 hours.") &&
        closed.includes("3 refused in the last 24 hours"),
      askedClosed,
      askedOpened,
      refusals: opened.includes(
        "3 deliveries refused in the last seven days: they weren't signed with this webhook's secret."
      ),
      delivery:
        opened.includes("payment.paid") &&
        opened.includes("Started 1 workflow"),
      // As the payload stands, its JSON laid out: the source's own example of a body, beside it, is on one line.
      payloadBeforeAsked: opened.includes(payloadShown),
      payload: withPayload.includes(payloadShown),
      asked: asked.slice(askedOpened.length, askedOpened.length + 2),
      matched: [
        "2 triggers match this type. A test event starts no workflow.",
        "An event from the sender would start Book a payment now, if its data is an input the workflow takes.",
        "An event from the sender would not start Thank the payer: its trigger still waits for an admin's approval.",
      ].map((sentence) => document.body.textContent.includes(sentence)),
    }).toStrictEqual({
      summary: true,
      askedClosed: 0,
      askedOpened: [
        { refusals: "source-shop" },
        { deliveries: "source-shop", page: undefined },
      ],
      refusals: true,
      delivery: true,
      payloadBeforeAsked: false,
      payload: true,
      asked: [
        { delivery: ["source-shop", "delivery-1"] },
        { sendTest: ["source-shop", { type: "payment.paid", data: {} }] },
      ],
      matched: [true, true, true],
    });
  });

  it("opens in one read of core, whatever the number of sources: each source comes with the workflows it starts", async () => {
    const invoices = { id: "wf-invoices", name: "Invoice check" };
    const thanks = { id: "wf-thanks", name: "Thank the payer" };
    const listed: EventSource[] = [
      { ...shop, workflows: [invoices, thanks] },
      { ...shop, id: "source-crm", name: "CRM", workflows: [] },
      { ...shop, id: "source-ledger", name: "Ledger", workflows: [invoices] },
    ];
    // Each read is answered a turn of the event loop after it is asked:
    // a read asked after an answer came is a round of its own.
    const asked: { read: string; round: number }[] = [];
    let answered = 0;
    const session = {
      workflowResources: {
        sources: {
          list: async () => {
            asked.push({ read: "sources", round: answered + 1 });
            const { promise, resolve } = Promise.withResolvers<null>();
            setTimeout(() => {
              resolve(null);
            }, 0);
            await promise;
            answered += 1;
            return listed;
          },
        },
      },
    };
    const core = {
      withSession: async <T,>(
        action: (given: typeof session) => Promise<T>
      ): Promise<T> => await action(session),
    };
    const top = createRootRoute();
    // The shell's part: an admin signed in, in the page's context.
    const shell = createRoute({
      getParentRoute: () => top,
      id: "_shell",
      beforeLoad: () => ({ identity: { userId: "me", role: "admin" } }),
    });
    const pageAt = {
      id: "/workflows/webhooks",
      path: "/workflows/webhooks",
      getParentRoute: () => shell,
    };
    // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
    const router = createRouter({
      routeTree: top.addChildren([shell.addChildren([page])]),
      history: createMemoryHistory({ initialEntries: ["/workflows/webhooks"] }),
      context: { core },
    });
    await act(async () => {
      const host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nProvider>
      );
      await router.load();
      await settled();
    });
    const rows = [...document.querySelectorAll("[data-slot='item']")].map(
      (row) => wordsOf(row)
    );

    const title = document.querySelector("h1");
    expect({
      title: title === null ? undefined : wordsOf(title),
      back: document.querySelector('a[href="/workflows"]')?.textContent,
      asked,
      rows,
    }).toStrictEqual({
      title: "Webhooks",
      back: "Workflows",
      asked: [{ read: "sources", round: 1 }],
      rows: [
        expect.stringContaining("Starts 2 workflows"),
        expect.stringContaining("Starts no workflow yet"),
        expect.stringContaining("Starts 1 workflow"),
      ],
    });
  });
});
