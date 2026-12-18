// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { TeammatesPort } from "./teammates.ts";
import {
  alerts,
  box,
  card,
  closePage,
  control,
  controls,
  details,
  field,
  missing,
  openPage,
  pageOf,
  press,
  proposalsOf,
  say,
  send,
  settle,
  stillPort,
  teammateOf,
  textOf,
  thread,
  type,
  windowOf,
  write,
} from "./test-page.tsx";

// The desk of one teammate as a person uses it, in the frame's own page and
// panel: its thread, a reply approved, taught, held or lost, what is
// written to it, and its details.

const opening = "Thanks for your message, here is your answer right away.";
const inbox = "inbox-triage";

/** Says it the person's way, in the reply that waits. */
const reword = async (): Promise<void> => {
  await write(
    "The reply",
    field("The reply").value.replace(opening, "Good to hear from you.")
  );
};

/** `port` with the one draft of Inbox Triage standing as `status`, whatever is asked of it. */
const standing = (
  port: TeammatesPort,
  status: "failed" | "invalidated" | "unknown_outcome",
  asked: Partial<TeammatesPort> = {}
): TeammatesPort => {
  const page = pageOf(port);
  const teammates = page.teammates.map((teammate) =>
    teammate.id === inbox && teammate.desk !== undefined
      ? {
          ...teammate,
          desk: {
            ...teammate.desk,
            thread: teammate.desk.thread.map((entry) =>
              entry.kind === "proposal"
                ? { ...entry, proposal: { ...entry.proposal, status } }
                : entry
            ),
          },
        }
      : teammate
  );
  const state = { status: "ready" as const, page: { ...page, teammates } };
  return { ...port, state: () => state, ...asked };
};

describe("the desk", () => {
  afterEach(closePage);

  it("opens on the Chief of Staff with the Orb, who says what needs the person", async () => {
    await openPage();
    expect({
      name: textOf("h1"),
      orb: document.querySelector('[data-slot="agent-orb"]') !== null,
    }).toStrictEqual({ name: "Stephen", orb: true });
    await press("What needs me today?");
    expect(
      missing(thread(), "things need you", "Inbox Triage", "waits for your yes")
    ).toStrictEqual([]);
  });

  it("shows who it is, where it answers and how far it may go", async () => {
    await openPage({ item: inbox });
    expect(
      missing(
        textOf('[data-slot="app-shell-header"]'),
        "Inbox Triage",
        "inbox@acme.example",
        "Asks first",
        "Preview"
      )
    ).toStrictEqual([]);
  });

  it("sends a reply to the address it names, and takes one set aside back", async () => {
    await openPage({ item: inbox });
    expect(card().textContent).toContain("femke@brightwater.example");
    await press("Not now");
    expect(card().textContent).toContain("Set aside");
    await press("Undo");
    await press("Approve & send");
    expect(
      missing(card().textContent, "Sent to Femke", "As it was written")
    ).toStrictEqual([]);
  });

  it("keeps the yes and the line it teaches together, and writes that way from then on", async () => {
    await openPage({ item: inbox });
    expect(controls("Always do it this way")).toStrictEqual([]);
    await reword();
    await press("Always do it this way");
    await press("Approve & send");
    expect(
      missing(
        thread(),
        "With your changes",
        "Playbook updated, version 2",
        "Open with: “Good to hear from you.”"
      )
    ).toStrictEqual([]);
    await press("Test with a customer email");
    expect(field("The reply").value).toContain("Good to hear from you.");
  });

  it("sends once, however often the yes is pressed while it goes", async () => {
    const port = stillPort();
    const gate = Promise.withResolvers<null>();
    const approve = vi.fn<TeammatesPort["approveProposal"]>(async (verdict) => {
      await gate.promise;
      await port.approveProposal(verdict);
    });
    await openPage({ item: inbox }, { ...port, approveProposal: approve });
    await press("Approve & send", card(), 2);
    await press("Approve & send", card());
    await act(async () => {
      gate.resolve(null);
      await settle();
    });
    expect({
      asked: approve.mock.calls.length,
      stands: proposalsOf(port, inbox).map(({ status }) => status),
    }).toStrictEqual({ asked: 1, stands: ["unknown_outcome", "sent"] });
  });

  it("says in the card why a yes was refused, with the person's words still in it", async () => {
    const port = stillPort();
    await openPage(
      { item: inbox },
      {
        ...port,
        approveProposal: async (verdict) => {
          await port.approveProposal({ ...verdict, hash: "another" });
        },
      }
    );
    await reword();
    await press("Approve & send");
    expect(alerts()).toContain("This changed in the meantime");
    expect(field("The reply").value).toContain("Good to hear from you.");
  });

  it("writes one anew when asked to", async () => {
    await openPage({ item: inbox });
    const before = field("The reply").value;
    await press("Redraft");
    expect(field("The reply").value).not.toBe(before);
    expect(card().textContent).toContain("Needs your yes");
  });

  it("asks whether one nobody could follow arrived, and offers nothing else", async () => {
    const told = vi.fn<TeammatesPort["reconcileUnknownOutcome"]>(async () => {
      await Promise.resolve();
    });
    await openPage(
      { item: inbox },
      standing(stillPort(), "unknown_outcome", {
        reconcileUnknownOutcome: told,
      })
    );
    expect(
      [...card().querySelectorAll("button")].map(({ textContent }) =>
        textContent.trim()
      )
    ).toStrictEqual([
      "It arrived",
      "It didn’t arrive",
      "Read what was written",
    ]);
    await press("It didn’t arrive");
    expect(told.mock.calls[0]?.[0]).toMatchObject({ outcome: "not_happened" });
  });

  it.each([
    ["failed", "Ask me again"],
    ["invalidated", "Write it again"],
  ] as const)(
    "offers what can still be done with one that is %s",
    async (status, way) => {
      await openPage({ item: inbox }, standing(stillPort(), status));
      expect(
        [...card().querySelectorAll("button")].map(({ textContent }) =>
          textContent.trim()
        )
      ).toStrictEqual([way, "Read what was written"]);
    }
  );

  it("goes on to the teammate work was handed to", async () => {
    const { places } = await openPage();
    await press("Handed to");
    expect(places).toStrictEqual([{ item: inbox }]);
  });

  it("leaves a colleague's teammate to them: who it is, and nothing it wrote", async () => {
    await openPage({ item: "quotes" });
    expect(
      missing(
        textOf('[aria-label^="About"]'),
        "Quotes & Follow-up",
        "Works for Sophie Martens",
        "quotes@acme.example"
      )
    ).toStrictEqual([]);
    expect([
      document.querySelector("article"),
      document.querySelector('[role="textbox"]'),
      controls("Details"),
    ]).toStrictEqual([null, null, []]);
  });

  it("only shows a draft to someone who reads along", async () => {
    const port = stillPort();
    const page = pageOf(port);
    const state = {
      status: "ready" as const,
      page: {
        ...page,
        teammates: page.teammates.map((teammate) => ({
          ...teammate,
          access: { canInspectThread: true, canAct: false, canManage: false },
        })),
      },
    };
    await openPage({ item: inbox }, { ...port, state: () => state });
    expect({
      readOnly: field("The reply").readOnly,
      decides: ["Not now", "Redraft"].flatMap((name) => controls(name)).length,
    }).toStrictEqual({ readOnly: true, decides: 0 });
  });
});

describe("writing to a teammate", () => {
  afterEach(closePage);

  it("teaches it a rule, has it write to a customer, and doesn't let it guess", async () => {
    await openPage({ item: inbox });
    await say("Always keep replies under 3 sentences");
    expect(thread()).toContain("Keep replies under 3 sentences.");
    await say("Send Brightwater a follow-up");
    expect(card().getAttribute("aria-label")).toContain("Reply to Femke");
    await say("What is the weather on Mars?");
    expect(thread()).toContain("I won’t guess");
  });

  it("keeps words that couldn't be sent, and says why", async () => {
    const port = stillPort();
    await openPage(
      { item: inbox },
      {
        ...port,
        say: async (message) => {
          await port.say({ ...message, teammateId: "quotes" });
        },
      }
    );
    await say("Thanks for yesterday");
    expect(box().textContent).toContain("Thanks for yesterday");
    expect(alerts()).toContain("Only Sophie Martens decides this");
  });

  it("tests on a customer's email in the thread, and sends nothing", async () => {
    const port = stillPort();
    await openPage({ item: inbox }, port);
    await press("Test with a customer email");
    expect(
      missing(
        thread(),
        "Test email",
        "Checked Brain",
        "Checked Playbook",
        "Nothing goes out"
      )
    ).toStrictEqual([]);
    expect(controls("Approve & send", card())).toStrictEqual([]);
    expect(proposalsOf(port, inbox).at(-1)).toMatchObject({
      rehearsal: true,
      status: "pending",
    });
  });

  it("keeps what was begun while an email is pasted to test with", async () => {
    await openPage({ item: inbox });
    await type("Half a thought");
    await press(
      "Test with a customer email",
      box().closest("form") ?? undefined
    );
    await press("Paste your own");
    const pasting = box().textContent;
    await press("Stop testing");
    expect({
      pasting: pasting.includes("Half a thought"),
      after: box().textContent.includes("Half a thought"),
    }).toStrictEqual({ pasting: false, after: true });
    await send();
    expect(thread()).toContain("Half a thought");
  });

  it("rests while it is paused, and works again once woken", async () => {
    await openPage({ item: "night-shift" });
    expect(document.querySelector('[role="textbox"]')).toBeNull();
    await press("Wake it up");
    await say("Thanks!");
    expect(thread()).toContain("Happy to help.");
  });
});

describe("the details", () => {
  afterEach(closePage);

  it("show what it did, what it runs, its playbook and what it may do", async () => {
    windowOf(1440);
    await openPage({ item: inbox });
    expect(
      missing(
        details(),
        "Live activity",
        "Waits for your yes",
        "Routines",
        "Morning sort",
        "Playbook",
        "Access",
        "Trust",
        "Email to people outside"
      )
    ).toStrictEqual([]);
  });

  it("turn a routine off", async () => {
    windowOf(1440);
    const port = stillPort();
    await openPage({ item: inbox }, port);
    await press("Morning sort");
    expect(teammateOf(port, inbox).desk?.routines[0]).toMatchObject({
      name: "Morning sort",
      on: false,
    });
  });

  it("have the playbook written in, and keep the words when it changed meanwhile", async () => {
    windowOf(1440);
    const port = stillPort();
    await openPage({ item: inbox }, port);
    await press("Edit the playbook");
    await write("Playbook", "Always sign as the team");
    await act(async () => {
      await port.updatePlaybook({
        teammateId: inbox,
        to: { version: 1, text: "Be brief" },
      });
    });
    await press("Save");
    expect(alerts()).toContain("Its playbook changed");
    expect(field("Playbook").value).toBe("Always sign as the team");
    await press("Cancel");
    await press("Edit the playbook");
    await write("Playbook", "Always sign as the team");
    await press("Save");
    expect(details()).toContain("version 3");
  });

  it("pause it: it asks first again, and its draft is void", async () => {
    windowOf(1440);
    await openPage({ item: inbox });
    await press("Pause");
    expect(card().textContent).toContain("This draft is void");
    expect(textOf('[data-slot="app-shell-header"]')).toContain("Paused");
  });

  it("open over a narrow window, close on Escape, and give focus back", async () => {
    windowOf(390);
    await openPage({ item: inbox });
    const toggle = control("Details");
    toggle.focus();
    await press("Details");
    const open = textOf('[role="dialog"]').includes("Live activity");
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );
      await settle();
    });
    expect({
      open,
      expanded: control("Details").getAttribute("aria-expanded"),
      focus: document.activeElement === toggle,
    }).toStrictEqual({ open: true, expanded: "false", focus: true });
  });
});
