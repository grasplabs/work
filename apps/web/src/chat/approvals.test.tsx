// @vitest-environment happy-dom
import type {
  ChatHeldDecided,
  ChatHeldDecision,
  ChatHeldStep,
  HeldAppCall,
} from "@grasp-os/shared/chat";
import type { PendingAction } from "@grasp-os/shared/connect";
import {
  agentIdSchema,
  chatIdSchema,
  workspaceIdSchema,
} from "@grasp-os/shared/ids";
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

import { WaitingForYou } from "./waiting-for-you.tsx";

// The calls one step of the chat's code holds for its person, against
// core's chats and connect's pending actions as the page reaches them over
// RPC, faked: each shows as one row (or as the email it sends), what it
// sends one press away, decided by one `chats.decide` for a press or for
// Approve all, flipped at once and back with core's reason when core
// refuses it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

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

/** A call connect holds for the person in chat `chat-1`. */
const action = (over: Partial<PendingAction>): PendingAction => ({
  id: "pending-1",
  subject: { type: "agent", agentId: agentIdSchema.parse("agent-1") },
  appVersion: null,
  mode: "interactive",
  context: {
    type: "chat",
    workspaceId: workspaceIdSchema.parse("person:someone"),
    chatId: chatIdSchema.parse("chat-1"),
  },
  restricted: false,
  permissionId: "permission-1",
  binding: null,
  connectionId: "connection-1",
  connectionName: "Linear",
  resource: null,
  action: "LINEAR_CREATE_LINEAR_ISSUE",
  idempotencyKey: "key-1",
  input: JSON.stringify({
    team_id: "team-9",
    title: "Send the invoice",
    assignee_id: null,
  }),
  inputHash: "c".repeat(64),
  requestedAt: "2026-11-15T10:00:00.000Z",
  ...over,
});

const issue = action({});

const visit = action({
  id: "pending-2",
  connectionId: "connection-2",
  connectionName: "Firecrawl",
  action: "FIRECRAWL_SCRAPE",
  permissionId: null,
  visits: ["https://example.com/report?week=48"],
  input: JSON.stringify({
    url: "https://example.com/report?week=48",
    formats: ["markdown"],
  }),
  inputHash: "d".repeat(64),
});

const mailInput = {
  mailbox: "sanne@noordkade.test",
  to: ["ben@acme.test"],
  subject: "Invoice INV-7",
  body: "Hi Ben,\n\nThe invoice is attached.",
};

const email = action({
  id: "pending-3",
  connectionId: "connection-3",
  connectionName: "Microsoft 365",
  action: "mail.send",
  input: JSON.stringify(mailInput),
  inputHash: "e".repeat(64),
  description: {
    title: "Send an email",
    fields: [
      { input: "mailbox", label: "From", value: mailInput.mailbox },
      { input: "to", label: "To", value: mailInput.to },
      { input: "subject", label: "Subject", value: mailInput.subject },
      { input: "body", label: "Body", value: mailInput.body },
    ],
    complete: true,
    shows: "email",
  },
});

/** A write to an App the chat holds for the person, decided one by one. */
const note: HeldAppCall = {
  id: "held-1",
  appId: "app-1",
  appName: "Notes",
  function: "notes.create",
  kind: "mutation",
  request: JSON.stringify({ args: { title: "Invoice sent" } }),
  requestHash: "f".repeat(64),
  heldAt: "2026-11-15T10:00:00.000Z",
  expiresAt: "2026-11-15T23:59:59.000Z",
};

/** How the fake core answers a decision. */
type Answer = (
  decisions: readonly ChatHeldDecision[]
) => Promise<ChatHeldDecided[]>;

/**
 * The chat's waiting calls against a core holding `actions` as one step,
 * each decided by `answer` (taken, by default: the call is then decided,
 * and the step goes on once all are), and `apps`, the App writes it holds.
 */
const shown = async (
  actions: readonly PendingAction[],
  {
    answer,
    running = true,
    apps = [],
  }: { answer?: Answer; running?: boolean; apps?: HeldAppCall[] } = {}
) => {
  const decides: ChatHeldDecision[][] = [];
  // The chats told to go on in a turn of their own (`onConfirmed`).
  const carriedOn: string[] = [];
  let appsHeld = apps;
  const step: ChatHeldStep = {
    step: "call-1",
    calls: actions.map(({ id }) => ({ id, state: "waiting", reason: null })),
  };
  const taken: Answer = async (decisions) => {
    await Promise.resolve();
    for (const { id } of decisions) {
      const call = step.calls.find((each) => each.id === id);
      if (call !== undefined) {
        call.state = "decided";
      }
    }
    return decisions.map(({ id }) => ({ id, outcome: "decided" }));
  };
  const session = {
    chats: {
      heldStep: async () => await Promise.resolve(step),
      heldCalls: async () => await Promise.resolve(appsHeld),
      confirmHeldCall: async (_chatId: string, id: string) => {
        await Promise.resolve();
        appsHeld = appsHeld.filter((call) => call.id !== id);
      },
      connectionRequests: async () => await Promise.resolve([]),
      packageRequests: async () => await Promise.resolve([]),
      decide: async (
        _chatId: string,
        _step: string,
        decisions: ChatHeldDecision[]
      ) => {
        decides.push(decisions);
        return await (answer ?? taken)(decisions);
      },
    },
    pendingActions: {
      list: async () => await Promise.resolve(actions),
    },
  };
  const core = {
    withSession: async <T,>(
      work: (reached: typeof session) => Promise<T>
    ): Promise<T> => await work(session),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <WaitingForYou
          chatId="chat-1"
          onApproved={() => {
            // No packages here.
          }}
          onConfirmed={() => {
            carriedOn.push("chat-1");
          }}
          running={running}
          sourceNames={new Map()}
          version={0}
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
  return { decides, carriedOn };
};

const pageText = (): string => document.body.textContent ?? "";

/** The button named `name`, as a screen reader hears it. */
const button = (name: string | RegExp): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find((each) => {
    const label = each.getAttribute("aria-label") ?? each.textContent ?? "";
    return typeof name === "string" ? label === name : name.test(label);
  });
  if (found === undefined) {
    throw new Error(`No button named ${String(name)}`);
  }
  return found;
};

const press = async (name: string | RegExp): Promise<void> => {
  await act(async () => {
    button(name).click();
    await Promise.resolve();
  });
  await settled();
};

/** The exact input Details shows, as its block draws it. */
const exactShown = (): string | undefined =>
  document.querySelector("pre")?.textContent ?? undefined;

describe("a step's held calls", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("show a change as one row, its sentence, its connection and the value that says most, with no input until Details is opened", async () => {
    await shown([issue]);

    const before = { text: pageText(), exact: exactShown() };
    const details = button("Details: Create issue");
    const closed = details.getAttribute("aria-expanded");
    await press("Details: Create issue");

    expect({
      sentence: before.text.includes("Create issue"),
      line: before.text.includes("Send the invoice"),
      exactBefore: before.exact,
      closed,
      open: details.getAttribute("aria-expanded"),
      exact: exactShown(),
      // An ID and an empty value aren't spelled out in words.
      values: pageText().includes("Team"),
      answers: [
        button("Decline: Create issue").textContent,
        button("Approve: Create issue").textContent,
      ],
    }).toStrictEqual({
      sentence: true,
      line: true,
      exactBefore: undefined,
      closed: "false",
      open: "true",
      exact: JSON.stringify(JSON.parse(issue.input), null, 2),
      values: false,
      answers: ["Decline", "Approve"],
    });
  });

  it("show a visit by the host it opens, its whole address quietly under it, the address only once, and exactly what it sends in Details", async () => {
    await shown([visit]);
    await press("Details: Open a web page on example.com");

    const text = pageText();
    expect({
      sentence: text.includes("Open a web page on example.com"),
      address: text.split("https://example.com/report?week=48").length - 1,
      exact: exactShown(),
    }).toStrictEqual({
      sentence: true,
      // In the row's line, and in the exact input: not again as a value.
      address: 2,
      exact: JSON.stringify(JSON.parse(visit.input), null, 2),
    });
  });

  it("show nothing of a withheld visit's addresses, as of any withheld input", async () => {
    await shown([{ ...visit, input: "", inputHash: "", withheld: "revoked" }]);

    const text = pageText();
    expect({
      host: text.includes("example.com"),
      withheld: text.includes(
        "Its details are withheld, so it can only be declined."
      ),
      approve: [...document.querySelectorAll("button")].some((each) =>
        (each.getAttribute("aria-label") ?? "").startsWith("Approve:")
      ),
    }).toStrictEqual({ host: false, withheld: true, approve: false });
  });

  it("show an email as itself, every value it has no place for beside it, and send it for exactly the input shown", async () => {
    const { decides } = await shown([email]);

    const text = pageText();
    const seen = {
      to: text.includes("ben@acme.test"),
      subject: text.includes("Invoice INV-7"),
      body: document.body.innerHTML.includes("The invoice is attached."),
      from: text.includes("From") && text.includes("sanne@noordkade.test"),
    };
    await press("Send: Send an email");

    expect({ seen, decides }).toStrictEqual({
      seen: { to: true, subject: true, body: true, from: true },
      decides: [
        [{ id: email.id, decision: "approve", inputHash: email.inputHash }],
      ],
    });
  });

  it("cut a long value visibly in Details, and show it whole one press on", async () => {
    const long = `${"The invoice covers the hours logged in November. ".repeat(8)}End.`;
    await shown([
      action({
        input: JSON.stringify({ title: "Invoice", description: long }),
      }),
    ]);
    await press(/^Details: /u);

    const cut = {
      whole: pageText()
        .replace(exactShown() ?? "", "")
        .includes("End."),
      marked: pageText().includes("…Show more"),
    };
    await press("Show more");

    expect({
      cut,
      whole: pageText()
        .replace(exactShown() ?? "", "")
        .includes("End."),
    }).toStrictEqual({ cut: { whole: false, marked: true }, whole: true });
  });

  it("say the warning only for a call that could pass on what the chat read in private", async () => {
    await shown([issue, action({ id: "pending-9", restricted: true })]);

    expect(
      pageText().split("This chat has read private information").length - 1
    ).toBe(1);
  });

  it("approve every waiting call with one decision, each for the input it was shown", async () => {
    const { decides } = await shown([issue, visit, email]);
    await press("Approve all");

    expect(decides).toStrictEqual([
      [
        { id: issue.id, decision: "approve", inputHash: issue.inputHash },
        { id: visit.id, decision: "approve", inputHash: visit.inputHash },
        { id: email.id, decision: "approve", inputHash: email.inputHash },
      ],
    ]);
  });

  it("keep Approve all from a call whose input is withheld, and say why", async () => {
    await shown([
      issue,
      action({
        id: "pending-7",
        withheld: "revoked",
        input: "",
        inputHash: "",
      }),
    ]);

    const all = button("Approve all");
    const reason = document.querySelector(
      `#${CSS.escape(all.getAttribute("aria-describedby") ?? "")}`
    );
    expect({
      disabled: all.getAttribute("aria-disabled") ?? String(all.disabled),
      reason: reason?.textContent,
      approves: [...document.querySelectorAll("button")].filter((each) =>
        (each.getAttribute("aria-label") ?? "").startsWith("Approve:")
      ).length,
    }).toStrictEqual({
      disabled: "true",
      reason: "One of these can only be declined.",
      approves: 1,
    });
  });

  it("flip a call as it is pressed, before core answers, and leave the others to answer", async () => {
    const { promise, resolve } = Promise.withResolvers<ChatHeldDecided[]>();
    await shown([issue, visit], { answer: async () => await promise });
    await press("Approve: Create issue");

    const flipped = {
      status: document.querySelector("output")?.getAttribute("aria-label"),
      waits: pageText().includes("It runs once the rest is decided."),
      others: button(/^Approve: Open a web page/u).textContent,
    };
    resolve([{ id: issue.id, outcome: "decided" }]);
    await settled();

    expect(flipped).toStrictEqual({
      status: "Create issue: Approved",
      waits: true,
      others: "Approve",
    });
  });

  it("put a call core refused back to waiting, with core's reason", async () => {
    await shown([issue], {
      answer: async () =>
        await Promise.resolve([
          {
            id: issue.id,
            outcome: "refused",
            reason: "It waited past its day.",
          },
        ]),
    });
    await press("Approve: Create issue");

    expect({
      reason: pageText().includes("It waited past its day."),
      approve: button("Approve: Create issue").textContent,
    }).toStrictEqual({ reason: true, approve: "Approve" });
  });

  it("put every call of a decision that failed back to waiting, with why", async () => {
    await shown([issue, visit], {
      answer: async () => {
        await Promise.resolve();
        throw new Error("Grasp can't be reached right now.");
      },
    });
    await press("Approve all");

    expect({
      reasons: pageText().split("Grasp can't be reached right now.").length - 1,
      all: button("Approve all").textContent,
    }).toStrictEqual({ reasons: 2, all: "Approve all" });
  });

  it("tell the chat to go on once an App write's confirmation went through, and not for a visit of the step, which goes on by itself", async () => {
    const { carriedOn } = await shown([visit], { apps: [note] });
    await press("Approve: Open a web page on example.com");
    const afterVisit = [...carriedOn];
    await press("Approve: Make a change in this App");

    expect({ afterVisit, carriedOn }).toStrictEqual({
      afterVisit: [],
      carriedOn: ["chat-1"],
    });
  });

  it("keep a declined call as one line that says so", async () => {
    await shown([issue]);
    await press("Decline: Create issue");

    expect({
      status: document.querySelector("output")?.getAttribute("aria-label"),
      answers: [...document.querySelectorAll("button")].some((each) =>
        (each.getAttribute("aria-label") ?? "").startsWith("Approve:")
      ),
    }).toStrictEqual({
      status: "Create issue: Declined",
      answers: false,
    });
  });
});
