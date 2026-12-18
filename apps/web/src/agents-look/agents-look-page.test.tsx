// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { typeInPrompt } from "../chat/test-typing.ts";
import { AgentsLookPage } from "./agents-look-page.tsx";
import type { AgentsLookPlace } from "./agents-look-page.tsx";
import { createPreviewPort } from "./preview-port.ts";
import type { TeammatesPort } from "./teammates.ts";

// `/agents-look` as a person uses it: the list and its threads, a reply
// approved and taught in the thread, what is typed, a test email, a new
// teammate, one added from the directory, and the company's people.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A preview whose clock stands still and whose teammates take no time. */
const stillPort = (): TeammatesPort =>
  createPreviewPort({
    now: () => new Date("2026-12-18T10:00:00Z"),
    wait: async () => {
      await Promise.resolve();
    },
  });

let close = async (): Promise<void> => {
  await Promise.resolve();
};

const Page = ({
  start,
  port,
}: {
  start: AgentsLookPlace;
  port: TeammatesPort;
}) => {
  const [place, setPlace] = useState(start);
  return <AgentsLookPage onGo={setPlace} place={place} port={port} />;
};

/** Lets everything a press set off come to its end: a turn of the event loop. */
const settle = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<null>();
  const { port1, port2 } = new MessageChannel();
  port1.addEventListener("message", () => {
    port1.close();
    resolve(null);
  });
  port1.start();
  port2.postMessage(null);
  await promise;
};

const open = async (
  start: AgentsLookPlace = {},
  port: TeammatesPort = stillPort()
): Promise<void> => {
  const spot = document.createElement("div");
  document.body.append(spot);
  const root = createRoot(spot);
  close = async () => {
    await act(async () => {
      root.unmount();
      await settle();
    });
    spot.remove();
  };
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <Page port={port} start={start} />
      </I18nProvider>
    );
    await settle();
  });
};

const nameOf = (element: Element): string =>
  element.getAttribute("aria-label") ?? element.textContent.trim();

/** The controls named so, on the page or in one part of it. */
const controls = (name: string, within: ParentNode = document): HTMLElement[] =>
  [
    ...within.querySelectorAll<HTMLElement>('button, input[type="radio"]'),
  ].filter((each) => nameOf(each).startsWith(name));

const control = (name: string, within?: ParentNode): HTMLElement => {
  const [found] = controls(name, within);
  if (found === undefined) {
    throw new Error(`No ${name} to press`);
  }
  return found;
};

const press = async (name: string, within?: ParentNode): Promise<void> => {
  await act(async () => {
    control(name, within).click();
    await settle();
  });
};

const textOf = (selector: string): string =>
  document.querySelector(selector)?.textContent ?? "";

const list = (): string => textOf('nav[aria-label="Teammates"]');
const thread = (): string => textOf('[aria-label^="Messages with"]');
const details = (): string => textOf("aside");

/** The last card in the thread. */
const card = (): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>("article")].at(-1);
  if (found === undefined) {
    throw new Error("No card in the thread");
  }
  return found;
};

const field = (name: string): HTMLInputElement | HTMLTextAreaElement => {
  const found = [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input, textarea"
    ),
  ].findLast((each) => nameOf(each) === name);
  if (found === undefined) {
    throw new Error(`No field ${name}`);
  }
  return found;
};

const write = async (name: string, words: string): Promise<void> => {
  const line = field(name);
  const prototype =
    line instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      line,
      words
    );
    line.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  });
};

/** Writes to the teammate whose thread is open, and sends it. */
const say = async (words: string): Promise<void> => {
  const box = document.querySelector<HTMLElement>('[role="textbox"]');
  if (box === null) {
    throw new Error("Nowhere to write");
  }
  await act(async () => {
    typeInPrompt(box, words);
    await settle();
  });
  await act(async () => {
    box.closest("form")?.requestSubmit();
    await settle();
  });
};

/** Those of `words` that `text` doesn't have. */
const missing = (text: string, ...words: string[]): string[] =>
  words.filter((each) => !text.includes(each));

/** Turns one of the two switches of its trust, and gives what it may do then. */
const turn = async (which: 0 | 1): Promise<string> => {
  const switches = document.querySelectorAll<HTMLElement>(
    'aside [role="switch"]'
  );
  await act(async () => {
    [...switches].at(which - 2)?.click();
    await settle();
  });
  return (
    ["Asks first", "Sends to colleagues", "Sends to anyone"].find((each) =>
      details().includes(each)
    ) ?? ""
  );
};

describe("the teammates preview", () => {
  afterEach(async () => {
    await close();
  });

  it("opens on the go-to teammate, and goes to another by the list and by a handoff", async () => {
    await open();
    expect(
      missing(list(), "Active", "Daily", "Weekly", "Waiting for your yes")
    ).toStrictEqual([]);
    expect(missing(thread(), "Kickoff Agenda.pdf")).toStrictEqual([]);
    await press("Handed to Inbox Triage");
    expect(thread()).toContain("Femke at Brightwater");
    await press("Partner Outreach");
    expect(thread()).not.toContain("Femke at Brightwater");
  });

  it("sends a reply as it stands, and takes one set aside back", async () => {
    await open({ item: "inbox-triage" });
    await press("Not now");
    expect(card().textContent).toContain("Set aside");
    expect(list()).toContain("Waiting for your yes on 1 reply");
    await press("Undo");
    await press("Approve & send");
    expect(
      missing(
        thread(),
        "Sent to Femke",
        "As it was written",
        "as soon as Femke"
      )
    ).toStrictEqual([]);
    expect(list()).toContain("Sent your reply to Femke");
  });

  it("writes it the person's way from then on, once told to", async () => {
    await open({ item: "inbox-triage" });
    expect(controls("Always do it this way")).toStrictEqual([]);
    await write(
      "The reply",
      field("The reply").value.replace(
        "Thanks for your message, here is your answer right away.",
        "Good to hear from you."
      )
    );
    await press("Always do it this way");
    await press("Approve & send");
    expect(
      missing(
        thread(),
        "With your changes",
        "Playbook updated · version 2",
        "Now: Open with: “Good to hear from you.”",
        "I do it your way from now on"
      )
    ).toStrictEqual([]);
    await press("Test with a customer email");
    expect(field("The reply").value).toContain("Good to hear from you.");
  });

  it("keeps what is typed as a rule, writes to a customer, and won't guess", async () => {
    await open({ item: "inbox-triage" });
    await say("Always keep replies under 3 sentences");
    expect(thread()).toContain("Keep replies under 3 sentences.");
    await say("Send Brightwater a follow-up");
    expect(thread()).toContain("Shall I send it?");
    expect(card().getAttribute("aria-label")).toContain("Reply to");
    await say("What is the weather on Mars?");
    expect(thread()).toContain("I won’t guess");
  });

  it("tests on a customer's email in the thread, and sends nothing", async () => {
    await open({ item: "inbox-triage" });
    await press("Test with a customer email");
    expect(
      missing(
        thread(),
        "Test email from Noor",
        "Found in the Brain",
        "Followed"
      )
    ).toStrictEqual([]);
    await press("Approve", card());
    expect(thread()).toContain("A test: nothing was sent");
    // Femke's real one still waits.
    expect(list()).toContain("Waiting for your yes on 1 reply");
    await press("Test with a customer email");
    await press("Test with a customer email");
    expect(thread()).toContain("The Brain has no answer to this");
  });

  it("rests while it is asleep, and works again once woken", async () => {
    await open({ item: "night-shift" });
    expect(document.querySelector('[role="textbox"]')).toBeNull();
    await press("Wake it up");
    await say("Thanks!");
    expect(thread()).toContain("Happy to help.");
  });

  it("shows its details on request, and turns a routine off and on", async () => {
    await open({ item: "inbox-triage" });
    expect(details()).toBe("");
    await press("Details");
    const seen = [];
    for (const _ of [1, 2]) {
      seen.push(control("Morning sort").getAttribute("aria-checked"));
      // One press after another is the point.
      // oxlint-disable-next-line no-await-in-loop
      await press("Morning sort");
    }
    expect(seen).toStrictEqual(["true", "false"]);
  });

  it("sends by itself only once it may, and to whom it may", async () => {
    await open({ item: "inbox-triage" });
    await press("Details");
    await press("Trust");
    // Who it may send to opens up only once it may send.
    expect([await turn(1), await turn(0), await turn(1)]).toStrictEqual([
      "Asks first",
      "Sends to colleagues",
      "Sends to anyone",
    ]);
    await say("Send Brightwater a follow-up");
    expect(thread()).toContain("By itself, as you allow it to");
  });

  it("leaves a colleague's teammate to them", async () => {
    await open({ item: "quotes" });
    await press("Details");
    expect(details()).toContain("Only Sophie can change this");
    expect(controls("More for")).toStrictEqual([]);
    await say("Always write in capitals");
    expect(thread()).toContain("only Sophie decides");
  });

  it("makes a teammate, shows it beside a real answer, and wakes it", async () => {
    await open();
    await press("New teammate");
    await press("Quote Follow-up");
    expect(field("Name").value).toBe("Quote Follow-up");
    await write("Name", "Pip");
    await press("Cloud");
    await press("Violet");
    expect(
      document.querySelector('[data-shape="cloud"][data-hue="violet"]')
    ).not.toBeNull();
    await act(async () => {
      field("Name").form?.requestSubmit();
      await settle();
    });
    expect(
      missing(
        document.body.textContent,
        "What you wrote",
        "What Pip would draft"
      )
    ).toStrictEqual([]);
    await press("Wake it up");
    expect(list()).toContain("Pip");
    expect(thread()).toContain("I’m awake");
  });

  it("is honest where no recent email is like the job", async () => {
    await open({ view: "new" });
    await write("Name", "Moss");
    await write("What should it own?", "Water the plants");
    await act(async () => {
      field("Name").form?.requestSubmit();
      await settle();
    });
    expect(document.body.textContent).toContain("nothing to compare");
    await press("Wake Moss up");
    expect(thread()).toContain("water the plants");
  });

  it("finds one in the directory and adds it to the list", async () => {
    await open();
    await press("Directory");
    await press("Finance");
    expect(controls("Add Lead Scout")).toStrictEqual([]);
    await press("All");
    await write("Search teammates, people, or suggestions", "best customers");
    await press("Add Lead Scout");
    expect(list()).toContain("Lead Scout");
    await press("Lead Scout, added");
    expect(thread()).toContain("Finn taught me how to work");
  });

  it("shows everyone with who works for them, and makes one for a person", async () => {
    await open({ view: "company" });
    expect(document.body.textContent).toContain(
      "14 people · 9 active teammates · 3 suggested gaps"
    );
    await press("Add teammate for Noah Jansen");
    expect(document.body.textContent).toContain("For Noah Jansen");
    // What is suggested for them is filled in already.
    expect(field("Name").value).toBe("Stock Watch");
    await act(async () => {
      field("Name").form?.requestSubmit();
      await settle();
    });
    await press("Wake Stock Watch up");
    expect(document.body.textContent).toContain("2 suggested gaps");
    await press("Stock Watch");
    expect(thread()).toContain("Hi Noah");
  });

  it("goes from a colleague's character to its thread", async () => {
    await open({ view: "company" });
    await press("Quotes & Follow-up");
    expect(thread()).toContain("I work for Sophie");
    expect(list()).toContain("From colleagues");
  });

  it("says so when something didn't go through", async () => {
    const port = stillPort();
    await open(
      { item: "inbox-triage" },
      {
        ...port,
        approve: async () => {
          await Promise.reject(new Error("teammate.conflict"));
        },
      }
    );
    await press("Approve & send");
    expect(document.body.textContent).toContain("That didn’t go through");
    expect(card().textContent).toContain("Needs your yes");
  });
});

describe("the preview's teammates", () => {
  it("refuse what was decided on an older state", async () => {
    const port = stillPort();
    let generation = 0;
    port.watch(({ teammates }) => {
      generation =
        teammates.find(({ id }) => id === "inbox-triage")?.generation ?? 0;
    })();
    const decided = { teammate: "inbox-triage", generation };
    await port.setTrust({
      ...decided,
      trust: { sends: true, external: false },
    });
    await expect(
      port.setTrust({ ...decided, trust: { sends: true, external: true } })
    ).rejects.toThrow("teammate.conflict");
    await expect(
      port.approve({
        teammate: "inbox-triage",
        draft: "draft-1",
        digest: "another",
        text: "Hi",
      })
    ).rejects.toThrow("teammate.conflict");
    await expect(
      port.setPaused({ teammate: "quotes", generation: 1, paused: true })
    ).rejects.toThrow("teammate.conflict");
  });
});
