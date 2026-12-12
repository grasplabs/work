// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  appMessage,
  briefCard,
  catalogEntry,
  connection,
} from "./home-fixtures.ts";
import {
  buttonIn,
  closeHome,
  counts,
  openHome,
  press,
} from "./home-harness.tsx";

// Home with the person's brief, against core faked at its RPC session
// (home-harness.tsx, home-brief-fake.ts): its notices among what waits,
// folded to their heads, from a connector of no vendor Grasp knows by
// name, each opened in place, rated, left out from now on, put off,
// marked done and brought back, the count Home says and the sidebar's
// the same; Look again, which asks for the brief anew and reads it until
// it is written, or says calmly why not, in a toast; and Tune Home, which
// keeps what the person chose of the connections they use, and suggests
// what the catalog offers to a person who uses none.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** The card of item `id`. */
const card = (id: string): HTMLElement => {
  const found = [
    ...document.querySelectorAll<HTMLElement>("[data-home-item]"),
  ].find((each) => each.dataset.homeItem === id);
  if (found === undefined) {
    throw new Error(`No card ${id}`);
  }
  return found;
};

/** The toasts in sight, each by what it says. */
const toasts = (): string[] =>
  [...document.querySelectorAll('[data-slot="toast"]')].map((each) =>
    each.textContent.trim()
  );

/** Types `value` into `field` and presses Enter, as a person does. */
const enter = async (field: HTMLInputElement | null, value: string) => {
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, value);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await act(async () => {
    field?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
    await Promise.resolve();
  });
};

const crm = connection("connection-crm", "custom-crm-mcp", {
  accountName: "sales@acme.test",
});
const desk = connection("connection-desk", "ticket-desk");
const connections = {
  listed: [crm, desk],
  catalog: {
    composio: "off" as const,
    entries: [
      catalogEntry("custom-crm-mcp", "Custom CRM"),
      catalogEntry("ticket-desk", "Ticket Desk"),
    ],
  },
};

describe("Home's brief", () => {
  afterEach(() => {
    closeHome();
  });

  it("lists a notice among what waits, folded to its head, and opens it in place with its tools", async () => {
    await openHome({
      items: [appMessage("note-2", "Invoices overdue")],
      brief: { cards: [briefCard("card-1", "Renewal waits on a signature")] },
      connections,
    });
    const notice = card("briefNotice:card-1");
    const folded = {
      head: notice.textContent.includes("Custom CRM"),
      summary: notice.textContent.includes("The renewal is due on Friday"),
      mark: notice.querySelector('[data-slot="brand-icon"]')?.textContent,
    };
    await press(buttonIn(notice, "Open"));

    expect({
      folded,
      opened: notice.textContent.includes("The renewal is due on Friday"),
      tools: ["Ask in chat", "Remind me later", "Mark done", "Useful"].map(
        (name) => buttonIn(notice, name) !== undefined
      ),
      source:
        buttonIn(notice, "Custom CRM: Renewal waits on a signature") !==
        undefined,
      counts: counts(),
    }).toStrictEqual({
      folded: { head: true, summary: false, mark: "C" },
      opened: true,
      tools: [true, true, true, true],
      source: true,
      counts: { home: 2, sidebar: 2 },
    });
  });

  it("marks a notice done with Undo, and puts it off until later", async () => {
    const { briefAsked } = await openHome({
      items: [],
      brief: {
        cards: [
          briefCard("card-1", "Renewal waits on a signature"),
          briefCard("card-2", "A new ticket names you"),
        ],
      },
    });
    await press(buttonIn(card("briefNotice:card-1"), "Open"));
    await press(buttonIn(card("briefNotice:card-1"), "Mark done"));
    await vi.waitFor(() => {
      expect(counts().sidebar).toBe(1);
    });
    await press(buttonIn(card("briefNotice:card-1"), "Undo"));
    await vi.waitFor(() => {
      expect(counts().sidebar).toBe(2);
    });
    await press(buttonIn(card("briefNotice:card-2"), "Open"));
    await press(buttonIn(card("briefNotice:card-2"), "Remind me later"));
    await press(
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent.trim() === "In an hour"
      )
    );
    await vi.waitFor(() => {
      expect(buttonIn(document.body, "1 later")).toBeDefined();
    });

    expect({
      dismissed: briefAsked.dismiss,
      reopened: briefAsked.reopen,
      snoozed: briefAsked.snooze.length,
      counts: counts(),
    }).toStrictEqual({
      dismissed: [{ cardId: "card-1" }],
      reopened: [{ cardId: "card-1" }],
      snoozed: 1,
      counts: { home: 1, sidebar: 1 },
    });
  });

  it("rates a notice, and leaves out similar from its source, with Undo", async () => {
    const { briefAsked } = await openHome({
      items: [],
      brief: { cards: [briefCard("card-1", "Renewal waits on a signature")] },
    });
    await press(buttonIn(card("briefNotice:card-1"), "Not useful"));
    const asking = document.body.textContent.includes("Less like this?");
    await press(buttonIn(document.body, "Leave out similar from Custom CRM"));
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("from now on.");
    });
    await press(
      [...document.querySelectorAll<HTMLElement>("output button")].find(
        (each) => each.textContent.trim() === "Undo"
      )
    );
    await vi.waitFor(() => {
      expect(briefAsked.savePreferences).toHaveLength(1);
    });

    expect({
      asking,
      rated: briefAsked.setFeedback,
      undone: briefAsked.savePreferences,
    }).toStrictEqual({
      asking: true,
      rated: [
        { cardId: "card-1", feedback: "down" },
        {
          cardId: "card-1",
          feedback: "down",
          muteRule:
            "Things like “Renewal waits on a signature” from Custom CRM",
        },
      ],
      undone: [{ enabledConnectionIds: [], focusRules: [], muteRules: [] }],
    });
  });

  it("looks again: asks for the brief anew, reads it until it is written, and shows what it wrote", async () => {
    const { briefAsked } = await openHome({
      items: [],
      brief: { written: [briefCard("card-9", "A contract came back signed")] },
    });
    await press(buttonIn(document.body, "Look again"));
    const checking = document.body.textContent.includes("Checking…");
    await vi.waitFor(
      () => {
        expect(card("briefNotice:card-9")).toBeDefined();
      },
      { timeout: 5000 }
    );

    expect({
      checking,
      refreshed: briefAsked.refresh,
      counts: counts(),
    }).toStrictEqual({
      checking: true,
      refreshed: 1,
      counts: { home: 1, sidebar: 1 },
    });
  });

  it("lets the person look again after losing contact during a refresh", async () => {
    const { briefAsked } = await openHome({
      items: [],
      brief: { readInterrupted: true },
    });
    await press(buttonIn(document.body, "Look again"));
    await vi.waitFor(
      () => {
        expect(toasts()).toHaveLength(1);
      },
      { timeout: 5000 }
    );
    await press(buttonIn(document.body, "Look again"));
    expect(briefAsked.refresh).toBe(2);
  });

  it("says calmly why it can't look again yet, in a toast beside Home", async () => {
    await openHome({ items: [], brief: { cooldown: true } });
    await press(buttonIn(document.body, "Look again"));
    const why =
      "Your brief was just updated. You can look again in a few minutes.";
    await vi.waitFor(() => {
      expect(toasts()).toStrictEqual([why]);
    });

    // Home's intro, the greeting and the lines that hold Look again, says nothing of it.
    const intro = buttonIn(document.body, "Look again")?.closest("p")
      ?.parentElement?.textContent;

    expect({
      intro: intro?.includes("No cards are waiting for you."),
      said: intro?.includes(why),
    }).toStrictEqual({ intro: true, said: false });
  });

  it("keeps what the person chose in Tune Home, of the connections they use", async () => {
    const { briefAsked } = await openHome({ items: [], connections });
    await press(buttonIn(document.body, "Tune Home"));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const switches = [
      ...(dialog?.querySelectorAll<HTMLElement>('[role="switch"]') ?? []),
    ].map((each) => each.getAttribute("aria-label"));
    await enter(
      dialog?.querySelector<HTMLInputElement>('input[aria-label="Show me"]') ??
        null,
      "prep for my meetings"
    );
    const pill =
      dialog === null
        ? undefined
        : buttonIn(dialog, "Remove prep for my meetings");
    await press(
      dialog?.querySelector<HTMLElement>(
        '[role="switch"][aria-label="Custom CRM (sales@acme.test)"]'
      ) ?? undefined
    );
    await press(dialog === null ? undefined : buttonIn(dialog, "Save"));
    await vi.waitFor(() => {
      expect(briefAsked.savePreferences).toHaveLength(1);
    });

    expect({
      switches,
      pill: pill !== undefined,
      saved: briefAsked.savePreferences,
    }).toStrictEqual({
      switches: ["Custom CRM (sales@acme.test)", "Ticket Desk"],
      pill: true,
      saved: [
        {
          enabledConnectionIds: ["connection-crm"],
          focusRules: ["prep for my meetings"],
          muteRules: [],
        },
      ],
    });
  });

  it("suggests what the catalog offers in Tune Home, to a person who uses no connection yet", async () => {
    await openHome({
      items: [],
      connections: {
        listed: [],
        catalog: {
          composio: "off",
          entries: [
            { ...catalogEntry("notes-box", "Notes Box"), source: "composio" },
            {
              ...catalogEntry("custom-crm-mcp", "Custom CRM"),
              description: "Deals and contacts, kept together.",
            },
            { ...catalogEntry("office-suite", "Office Suite"), suite: true },
            { ...catalogEntry("vault", "Vault"), sharedOnly: true },
            { ...catalogEntry("old-desk", "Old Desk"), offered: false },
            catalogEntry("ticket-desk", "Ticket Desk"),
          ],
        },
      },
    });
    await press(buttonIn(document.body, "Tune Home"));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const links = [...(dialog?.querySelectorAll("a") ?? [])].map((each) => ({
      name: each.getAttribute("aria-label") ?? each.textContent.trim(),
      to: decodeURIComponent(each.getAttribute("href") ?? ""),
    }));

    expect({
      links,
      described: dialog?.textContent.includes(
        "Deals and contacts, kept together."
      ),
      switches: dialog?.querySelectorAll('[role="switch"]').length,
    }).toStrictEqual({
      links: [
        {
          name: "Connect Office Suite",
          to: "/connectors/connector:office-suite",
        },
        {
          name: "Connect Custom CRM",
          to: "/connectors/connector:custom-crm-mcp",
        },
        {
          name: "Connect Ticket Desk",
          to: "/connectors/connector:ticket-desk",
        },
        { name: "Connect Notes Box", to: "/connectors/composio:notes-box" },
        { name: "All connectors", to: "/connectors" },
      ],
      described: true,
      switches: 0,
    });
  });
});
