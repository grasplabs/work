// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { AgentsLookPage } from "./agents-look-page.tsx";
import type { AgentsLookPlace } from "./agents-look-page.tsx";
import { createPreviewPort } from "./preview-port.ts";
import type { TeammatesPort } from "./teammates.ts";

// `/agents-look` as a person uses it: the list and its tray, how much a
// teammate does by itself, shadow mode, a reply approved and taught, and a
// test email. The Orbs draw nothing here: what they do is said in words.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A preview whose clock stands still and whose rehearsals take no time. */
const stillPort = (): TeammatesPort =>
  createPreviewPort({
    now: () => new Date("2026-12-18T10:00:00Z"),
    beat: async () => {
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
  return (
    <AgentsLookPage
      leave={{ brain: () => {}, workflows: () => {} }}
      onGo={setPlace}
      place={place}
      port={port}
    />
  );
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

/** The control named so, in the sheet over the page while one is open. */
const control = (name: string): HTMLElement => {
  const within = document.querySelector('[role="dialog"]') ?? document.body;
  const found = [
    ...within.querySelectorAll<HTMLElement>('button, [role="tab"]'),
  ].find((each) => nameOf(each).startsWith(name));
  if (found === undefined) {
    throw new Error(`No ${name} to press`);
  }
  return found;
};

const press = async (name: string): Promise<void> => {
  await act(async () => {
    control(name).click();
    await settle();
  });
};

const field = (name: string): HTMLInputElement | HTMLTextAreaElement => {
  const found = [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input, textarea"
    ),
  ].find((each) => nameOf(each) === name);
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

/** What is in the tray. */
const tray = (): string => document.querySelector("article")?.textContent ?? "";

const page = (): string => document.body.textContent;

const chosen = (name: string): boolean =>
  control(name).getAttribute("aria-pressed") === "true";

const reply = (): string => field("The reply").value;

/** Those of `words` that `text` doesn't have. */
const missing = (text: string, ...words: string[]): string[] =>
  words.filter((each) => !text.includes(each));

const part = (name: string): string =>
  document.querySelector(`section[aria-label="${name}"]`)?.textContent ?? "";

/** Names a job in the person's own words. */
const ask = async (words: string): Promise<void> => {
  await write("The job, in your own words", words);
  await press("Show me");
};

describe("the teammates preview", () => {
  afterEach(async () => {
    await close();
  });

  it("opens on the first teammate, and goes to another and to what waits", async () => {
    await open();
    expect(
      missing(
        tray(),
        "sales.acme-4821@graspmail.com",
        "Approved by Ruben",
        "Never sees your personal Brain or private mail",
        "4-day quote follow-up",
        "Inbound Enterprise Lead"
      )
    ).toStrictEqual([]);

    await press("Inbox Triage");
    expect(tray()).not.toContain("sales.acme-4821@graspmail.com");

    await press("Needs your yes");
    expect(tray()).toContain("Sophie Laurent");
    expect(reply()).toContain("a first answer within 4 hours");
  });

  it("pauses a teammate, whose replies then wait, and wakes it again", async () => {
    await open();
    await press("Pause");
    expect(tray()).toContain("I’m asleep");
    expect(
      control("Test with a customer email").getAttribute("aria-disabled")
    ).toBe("true");

    await press("Read and decide");
    await press("Approve & send");
    expect(page()).toContain("One teammate at work. 2 replies need your yes");

    await press("Sales Follow-Up");
    await press("Resume");
    expect(tray()).toContain("May I send it?");
  });

  it("lets a teammate send by itself only after a yes, and takes it back at once", async () => {
    await open();
    expect(tray()).toContain("14 approved without edits · Ready to promote");
    await press("Does it, then tells you");
    await press("Keep asking me");
    expect(chosen("Asks first")).toBeTruthy();

    await press("Does it, then tells you");
    await press("Let it send");
    expect(tray()).toContain("You gave it your yes");

    await press("Asks first");
    expect(tray()).toContain("Ready to promote");
  });

  it("shows what a new teammate would have written beside what was sent, then wakes it", async () => {
    await open({ item: "new" });
    await press("Answer demo requests");
    expect(part("What you sent")).toContain("I will look up the SLA for you");
    expect(part("What this teammate would have written")).toContain(
      "Tuesday 10:00"
    );
    expect(
      missing(
        tray(),
        "Enterprise SLA: 4h response — Brain · Company",
        "Tuesday 10:00 — Free on Calendar"
      )
    ).toStrictEqual([]);

    await press("Wake it up");
    expect(page()).toContain("3 teammates at work");
    await press("Go to its desk");
    expect(
      missing(tray(), "demo.acme-4821@graspmail.com", "No replies yet")
    ).toStrictEqual([]);
  });

  it("finds the job in a plain sentence, and says so when no email fits it", async () => {
    await open({ item: "new" });
    await ask("Water the plants");
    expect(tray()).toContain("I found no recent customer email about that");
    await ask("Remind customers who pay late");
    expect(tray()).toContain("Invoice Care");
  });

  it("sends an approved reply, keeps its receipt, and goes on to the next", async () => {
    await open({ item: "home" });
    await press("Approve & send");
    expect(tray()).toContain("Sent to Sophie Laurent");
    expect(part("What you changed")).toBe("");
    expect(page()).toContain("One reply needs your yes");

    await press("Next");
    expect(tray()).toContain("Milan Kova");
    await press("Sales Follow-Up");
    expect(
      missing(tray(), "15 approved without edits", "Sophie Laurent")
    ).toStrictEqual([]);
  });

  it("keeps an edit to the one reply until the person makes it the playbook's", async () => {
    await open({ item: "home" });
    await write(
      "The reply",
      reply().replace("Let me know what you think.", "Speak soon, Sophie.")
    );
    await press("Approve & send");

    expect(chosen("Just this reply")).toBeTruthy();
    await press("Always do it this way");
    // The name is the customer's, whoever that is next time.
    expect(
      missing(
        part("What you changed"),
        "Was: End with: “Let me know what you think.”",
        "Becomes: End with: “Speak soon, {first name}.”"
      )
    ).toStrictEqual([]);

    await press("Update playbook");
    await press("See playbook");
    expect(tray()).toContain("Playbook, version 5");
    expect(part("Versions")).toContain("Speak soon, {first name}.");

    await press("Test with a customer email");
    await press("Send test email");
    expect(reply()).toContain("Speak soon, Noor.");
  });

  it("shows what a test email has it look at, and sends nothing", async () => {
    await open();
    await press("Test with a customer email");
    await press("Send test email");
    expect(
      missing(
        page(),
        "Found in the Brain: Two-year term: 8% off",
        "Free on your calendar: Tuesday 10:00 or Wednesday 14:30",
        "Followed “How we follow up a quote”, version 4"
      )
    ).toStrictEqual([]);
    expect(reply()).toContain("the price goes down by 8%");

    await press("Approve");
    expect(page()).toContain("2 replies need your yes");
    expect(page()).toContain("14 approved without edits");
  });

  it("answers a question the person types, and doesn't guess what the Brain doesn't know", async () => {
    await open();
    await press("Test with a customer email");
    await write("The customer’s email", "What colour is your office door?");
    await press("Send test email");
    expect(reply()).not.toContain("%");
    expect(page()).not.toContain("Found in the Brain");
  });

  it("says so when an approval is refused, and leaves the reply waiting", async () => {
    const port = stillPort();
    await open(
      { item: "home" },
      {
        ...port,
        approve: async () => {
          await Promise.resolve();
          throw new Error("teammate.conflict");
        },
      }
    );
    await press("Approve & send");
    expect(page()).toContain("That didn’t go through. Try it once more.");
    expect(reply()).toContain("Hi Sophie,");
  });
});
