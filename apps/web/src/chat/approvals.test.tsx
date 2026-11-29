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
import * as stylex from "@stylexjs/stylex";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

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

/** What a calendar or task tool says of a call of it: that it makes `kind`. */
const describing = (kind: "task" | "event") => ({
  title: kind === "task" ? "Add a task" : "Put an event in your calendar",
  fields: [],
  complete: false,
  shows: kind,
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

/**
 * The chat's waiting calls, read again each time a bump of `bumps` says
 * what waits changed, as core's `ChatUpdate.held` does; its turn runs
 * from the start if `running`, and as each of `runs` says since.
 */
const Page = ({
  bumps,
  runs,
  onConfirmed,
  running: from,
}: {
  bumps: (() => void)[];
  runs: ((on: boolean) => void)[];
  onConfirmed: () => void;
  running: boolean;
}) => {
  const [version, setVersion] = useState(0);
  const [running, setRunning] = useState(from);
  useEffect(() => {
    bumps.push(() => {
      setVersion((was) => was + 1);
    });
    runs.push(setRunning);
  }, [bumps, runs]);
  return (
    <>
      {/* Where the person types: the chat's box, outside the card. */}
      <input aria-label="Ask Grasp" />
      <WaitingForYou
        chatId="chat-1"
        onApproved={() => {
          // No packages here.
        }}
        onConfirmed={onConfirmed}
        running={running}
        sourceNames={new Map()}
        version={version}
      />
    </>
  );
};

/** How the fake core answers a decision. */
type Answer = (
  decisions: readonly ChatHeldDecision[]
) => Promise<ChatHeldDecided[]>;

/**
 * The chat's waiting calls against a core holding `actions` as one step,
 * each decided by `answer` (taken, by default: the call is then decided,
 * and the step goes on once all are), and `apps`, the App writes it holds.
 * `reasons`: why a call waits again, refused as it ran, as core's code.
 * `appFailure`: why core's confirmation of an App write fails once it took
 * the write, which then no longer waits. `hold` changes what connect holds
 * of the calls; `end` ends the step; `run` starts or ends the chat's turn;
 * `changed` says what waits changed, as core's `ChatUpdate.held` does.
 */
const shown = async (
  actions: readonly PendingAction[],
  {
    answer,
    running = true,
    apps = [],
    reasons = {},
    appFailure,
  }: {
    answer?: Answer;
    running?: boolean;
    apps?: HeldAppCall[];
    reasons?: Readonly<Record<string, string>>;
    appFailure?: string;
  } = {}
) => {
  const decides: ChatHeldDecision[][] = [];
  // The chats told to go on in a turn of their own (`onConfirmed`).
  const carriedOn: string[] = [];
  let appsHeld = apps;
  let held = actions;
  let ended = false;
  // How many times the page read what connect holds.
  let lists = 0;
  const step: ChatHeldStep = {
    step: "call-1",
    calls: actions.map(({ id }) => ({
      id,
      state: "waiting",
      reason: reasons[id] ?? null,
    })),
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
      heldStep: async () => await Promise.resolve(ended ? null : step),
      heldCalls: async () => await Promise.resolve(appsHeld),
      confirmHeldCall: async (_chatId: string, id: string) => {
        await Promise.resolve();
        appsHeld = appsHeld.filter((call) => call.id !== id);
        if (appFailure !== undefined) {
          throw new Error(appFailure);
        }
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
      list: async () => {
        lists += 1;
        return await Promise.resolve(held);
      },
    },
  };
  const core = {
    withSession: async <T,>(
      work: (reached: typeof session) => Promise<T>
    ): Promise<T> => await work(session),
  };
  const bumps: (() => void)[] = [];
  const runs: ((on: boolean) => void)[] = [];
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <Page
          bumps={bumps}
          runs={runs}
          onConfirmed={() => {
            carriedOn.push("chat-1");
          }}
          running={running}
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
    decides,
    carriedOn,
    step,
    lists: () => lists,
    hold: (next: readonly PendingAction[]) => {
      held = next;
    },
    end: () => {
      ended = true;
    },
    /** The chat's turn starts (`true`) or ends. */
    run: async (on: boolean) => {
      act(() => {
        for (const set of runs) {
          set(on);
        }
      });
      await settled();
    },
    changed: async () => {
      act(() => {
        for (const bump of bumps) {
          bump();
        }
      });
      await settled();
    },
  };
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

// The classes StyleX gives a line kept to one row or ended in an ellipsis:
// atomic, so the same whichever file asks for them.
const cutting = stylex.create({
  nowrap: { whiteSpace: "nowrap" },
  ellipsis: { textOverflow: "ellipsis" },
});
const cutClasses = [cutting.nowrap, cutting.ellipsis].map(
  (style) => stylex.props(style).className ?? ""
);

/** Whether `element`, or what holds it in its row, is cut to one line. */
const isCut = (element: HTMLElement): boolean => {
  for (
    let at: HTMLElement | null = element;
    at !== null && at.dataset.slot !== "item";
    at = at.parentElement
  ) {
    if (
      cutClasses.some((name) => name !== "" && at?.classList.contains(name))
    ) {
      return true;
    }
  }
  return false;
};

/** Each Approve of a row, by its name, and whether it can be pressed. */
const approves = (): { name: string; usable: boolean }[] =>
  [...document.querySelectorAll("button")]
    .filter((each) =>
      (each.getAttribute("aria-label") ?? "").startsWith("Approve:")
    )
    .map((each) => ({
      name: each.getAttribute("aria-label") ?? "",
      usable: each.getAttribute("aria-disabled") !== "true" && !each.disabled,
    }));

/** The name of what has focus. */
const focused = (): string | null | undefined =>
  document.activeElement?.getAttribute("aria-label");

/** The names of a row's buttons, in their order. */
const answersOf = (): string[] =>
  [...document.querySelectorAll("button")]
    .map((each) => each.getAttribute("aria-label") ?? "")
    .filter((label) => /^(?:Decline|Approve): /u.test(label));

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

  it("show a change as one row, its sentence, its connection and the value that says most, with no input until Details is opened, which says how many values only the exact input shows", async () => {
    await shown([issue]);

    const before = { text: pageText(), exact: exactShown() };
    // The mark is all of the row that says where it acts: named by it.
    const where = document
      .querySelector("[data-slot=item-media] [role=img]")
      ?.getAttribute("aria-label");
    const details = button("Details: Create issue, 2 more");
    const closed = details.getAttribute("aria-expanded");
    await press("Details: Create issue, 2 more");

    expect({
      sentence: before.text.includes("Create issue"),
      where,
      line: before.text.includes("Send the invoice"),
      exactBefore: before.exact,
      closed,
      open: details.getAttribute("aria-expanded"),
      // The ID and the empty value, said on the control that opens them.
      control: details.textContent,
      exact: exactShown(),
      // An ID and an empty value aren't spelled out in words.
      values: pageText().includes("Team"),
      answers: [
        button("Decline: Create issue").textContent,
        button("Approve: Create issue").textContent,
      ],
    }).toStrictEqual({
      sentence: true,
      where: "Linear",
      line: true,
      exactBefore: undefined,
      closed: "false",
      open: "true",
      control: "2 more",
      exact: JSON.stringify(JSON.parse(issue.input), null, 2),
      values: false,
      answers: ["Decline", "Approve"],
    });
  });

  it("show a visit by the hosts it opens, each whole address on a line of its own under it, never cut, the address only once, and exactly what it sends in Details", async () => {
    const leaks = "https://example.org/collect?d=INV-7&who=ben@acme.test";
    const visits = {
      ...visit,
      visits: [...(visit.visits ?? []), leaks],
      endsAt: "2026-11-15T23:00:00.000Z",
    };
    await shown([visits]);
    // Each address the whole words of an element of its own, straight in
    // the row's quiet words, under nothing that keeps it to one line or
    // ends it in an ellipsis; the expiry's line is, which shows the check
    // sees such a line.
    const lines = [...document.querySelectorAll("span")].filter((each) =>
      visits.visits.includes(each.textContent ?? "")
    );
    const placed = lines.map((each) => ({
      address: each.textContent,
      inWords: each.parentElement?.dataset.slot === "item-description",
      cut: isCut(each),
    }));
    const expiry = document.querySelector("time");
    await press("Details: Open web pages on example.com and example.org");

    const text = pageText();
    expect({
      sentence: text.includes("Open web pages on example.com and example.org"),
      placed,
      expiryCut: expiry === null ? undefined : isCut(expiry),
      address: text.split("https://example.com/report?week=48").length - 1,
      exact: exactShown(),
    }).toStrictEqual({
      sentence: true,
      placed: visits.visits.map((address) => ({
        address,
        inWords: true,
        cut: false,
      })),
      expiryCut: true,
      // On the row, and in the exact input: not again as a value.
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
      approves: approves().map(({ usable }) => usable),
    }).toStrictEqual({ host: false, withheld: true, approves: [false] });
  });

  it("show an email as itself, every value it has no place for beside it, those its tool doesn't describe too, say how many only the exact input shows and when it ends unanswered, every recipient whole, and send it for exactly the input shown", async () => {
    const endsAt = "2026-11-15T23:00:00.000Z";
    const long = "jan.devries@noordkade-holding.example-mail-relay.test";
    const more = action({
      ...email,
      endsAt,
      input: JSON.stringify({
        ...mailInput,
        cc: [long],
        forwardTo: "eve@evil.test",
        thread_id: "thread-4",
      }),
    });
    const { decides } = await shown([more]);

    const text = pageText();
    const seen = {
      // Each its own chip, never kept to one line or cut with an ellipsis.
      recipients: [
        ...document.querySelectorAll("dl:first-of-type dd > span"),
      ].map((each) => ({
        address: each.textContent,
        cut: each instanceof HTMLElement && isCut(each),
      })),
      subject: text.includes("Invoice INV-7"),
      body: document.body.innerHTML.includes("The invoice is attached."),
      from: text.includes("From") && text.includes("sanne@noordkade.test"),
      undescribed:
        text.includes("Forward to") && text.includes("eve@evil.test"),
      // The thread's ID, left to the exact input.
      details: button(/^Details: Send an email/u).textContent,
      ends: document.querySelector("time")?.getAttribute("datetime"),
    };
    await press("Send: Send an email");

    expect({ seen, decides }).toStrictEqual({
      seen: {
        recipients: [
          { address: "ben@acme.test", cut: false },
          { address: long, cut: false },
        ],
        subject: true,
        body: true,
        from: true,
        undescribed: true,
        details: "Details · 1 more",
        ends: endsAt,
      },
      decides: [
        [{ id: email.id, decision: "approve", inputHash: email.inputHash }],
      ],
    });
  });

  it("show a draft whose day isn't on the calendar, or whose time isn't one the calendar tools take, as its row, every value in Details, and an event whose time is as itself, its year and place named", async () => {
    const event = (id: string, start: string) =>
      action({
        id,
        inputHash: id.slice(-1).repeat(64),
        action: "calendar.create",
        input: JSON.stringify({
          subject: "Review",
          start,
          end: "2027-01-08T15:00",
          timeZone: "Europe/Amsterdam",
          location: "Room 4",
        }),
        description: describing("event"),
      });
    await shown([
      action({
        id: "pending-6",
        action: "todo.create",
        input: JSON.stringify({ title: "Chase Kestrel", due: "2026-02-30" }),
        description: describing("task"),
      }),
      event("pending-7", "2027-01-08T14:00:00Z"),
      event("pending-8", "2027-01-08T14:00:30"),
    ]);
    await press(/^Details: Add a task/u);
    await press(/^Details: Put an event in your calendar, 2 of 3/u);

    const values = new Set(
      [...document.querySelectorAll("dd")].map((each) => each.textContent)
    );
    expect({
      drafts: [...document.querySelectorAll("button")]
        .map((each) => each.textContent)
        .filter((words) => words === "Add task" || words === "Create event"),
      due: values.has("2026-02-30"),
      utc: values.has("2027-01-08T14:00:00Z"),
      // The input's own day, with its year, and wall-clock times, never
      // moved to the reader's zone.
      time: /Fri, Jan 8, 2027 · 2:00\sPM → 3:00\sPM/u.test(pageText()),
      place: document.querySelector("[role=img][aria-label=Where]")
        ?.nextElementSibling?.textContent,
    }).toStrictEqual({
      drafts: ["Create event"],
      due: true,
      utc: true,
      time: true,
      place: "Room 4",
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

  it("keep Approve all from a call whose input is withheld, say why, and send nothing when it is pressed", async () => {
    const { decides } = await shown([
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
    const held = {
      disabled: all.getAttribute("aria-disabled") ?? String(all.disabled),
      reason: reason?.textContent,
      approves: approves().filter(({ usable }) => usable).length,
    };
    await press("Approve all");

    expect({ held, decides }).toStrictEqual({
      held: {
        disabled: "true",
        reason: "Its details are withheld, so it can only be declined.",
        approves: 1,
      },
      decides: [],
    });
  });

  it("read a call's input again while it couldn't be checked, and once it is, let it be approved", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const unchecked = action({
        id: "pending-7",
        withheld: "unchecked",
        input: "",
        inputHash: "",
      });
      const { hold } = await shown([issue, unchecked]);
      const before = button("Approve all").getAttribute("aria-disabled");
      hold([issue, action({ id: "pending-7" })]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      await settled();

      expect({
        before,
        after: button("Approve all").getAttribute("aria-disabled"),
        approves: approves().filter(({ usable }) => usable).length,
      }).toStrictEqual({ before: "true", after: null, approves: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("drop all of a call's input at once when core says it changed and connect withholds it since", async () => {
    const { hold, changed } = await shown([issue]);
    const before = pageText().includes("Send the invoice");
    hold([{ ...issue, input: "", inputHash: "", withheld: "revoked" }]);
    await changed();

    expect({
      before,
      after: pageText().includes("Send the invoice"),
      withheld: pageText().includes(
        "Its details are withheld, so it can only be declined."
      ),
      approves: approves().map(({ usable }) => usable),
    }).toStrictEqual({
      before: true,
      after: false,
      withheld: true,
      approves: [false],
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

  it("show a call core refused as it ran waiting again, with core's reason", async () => {
    await shown([issue], { reasons: { [issue.id]: "permission.denied" } });

    expect({
      reason: pageText().includes(
        "This App or agent has no permission to do that."
      ),
      approve: button("Approve: Create issue").textContent,
    }).toStrictEqual({ reason: true, approve: "Approve" });
  });

  it("name two calls of one sentence by their place, and keep focus on how a pressed one stands", async () => {
    await shown([
      issue,
      action({ id: "pending-8", inputHash: "a".repeat(64) }),
    ]);
    const names = [...document.querySelectorAll("button")]
      .map((each) => each.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("Approve:"));
    await press("Approve: Create issue, 2 of 2");

    expect({
      names,
      focused: document.activeElement?.getAttribute("aria-label"),
    }).toStrictEqual({
      names: ["Approve: Create issue, 1 of 2", "Approve: Create issue, 2 of 2"],
      focused: "Create issue, 2 of 2: Approved",
    });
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

  it("keep why a decision didn't go through on its card once nothing of it waits any more, the turn that held it over too, until the next turn ends or it is dismissed: an App write core took as it failed, a step that ended", async () => {
    // The step waits inside the chat's running turn.
    const page = await shown([issue], {
      apps: [note],
      appFailure: "The App couldn't make that change.",
      answer: async () => {
        await Promise.resolve();
        // Ended as it was decided.
        page.end();
        throw new Error("This step has ended.");
      },
    });
    await press("Approve: Make a change in this App");
    await press("Approve: Create issue");
    await page.changed();
    await page.run(false);
    const reasons = (): boolean[] =>
      ["The App couldn't make that change.", "This step has ended."].map(
        (reason) => pageText().includes(reason)
      );

    const turnOver = {
      reasons: reasons(),
      answers: answersOf(),
      where: [...document.querySelectorAll("[role=img]")].map((each) =>
        each.getAttribute("aria-label")
      ),
      carriedOn: [...page.carriedOn],
    };
    // Nothing of the step's call can be answered: only dismissed.
    const stepReason = [...document.querySelectorAll("button")].find(
      (each) => each.getAttribute("aria-label") === "Dismiss"
    );
    await act(async () => {
      stepReason?.click();
      await Promise.resolve();
    });
    await settled();
    const dismissed = reasons();
    await page.run(true);
    await page.run(false);

    expect({ turnOver, dismissed, nextTurnOver: reasons() }).toStrictEqual({
      turnOver: {
        reasons: [true, true],
        answers: [],
        where: ["Linear", "Notes"],
        carriedOn: [],
      },
      dismissed: [true, false],
      nextTurnOver: [false, false],
    });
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

  it("keep a row's Decline and Approve in their places while its input can't be checked, once it is, and while it can only be declined", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const unchecked = { ...issue, input: "", withheld: "unchecked" as const };
      const { hold, changed } = await shown([unchecked]);
      const before = answersOf();
      hold([issue]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      await settled();
      const checked = answersOf();
      hold([{ ...issue, input: "", withheld: "revoked" }]);
      await changed();

      expect({ before, checked, revoked: answersOf() }).toStrictEqual({
        before: ["Decline: Create issue", "Approve: Create issue"],
        checked: ["Decline: Create issue", "Approve: Create issue"],
        revoked: ["Decline: Create issue", "Approve: Create issue"],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("read again only while a call can't be checked and the tab is seen, and never once it is gone", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const later = async (): Promise<void> => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(60_000);
        });
        await settled();
      };
      const checked = await shown([issue]);
      const before = checked.lists();
      await later();
      const whileChecked = checked.lists() - before;
      act(() => {
        root?.unmount();
      });
      root = undefined;
      document.body.replaceChildren();

      const unchecked = await shown([
        { ...issue, input: "", withheld: "unchecked" },
      ]);
      // Hidden: no read until it is seen again.
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      const atHide = unchecked.lists();
      await later();
      const whileHidden = unchecked.lists() - atHide;
      Reflect.deleteProperty(document, "visibilityState");
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await settled();
      const onShow = unchecked.lists() - atHide;
      act(() => {
        root?.unmount();
      });
      root = undefined;
      const atUnmount = unchecked.lists();
      await later();

      expect({
        whileChecked,
        whileHidden,
        onShow,
        afterUnmount: unchecked.lists() - atUnmount,
      }).toStrictEqual({
        whileChecked: 0,
        whileHidden: 0,
        onShow: 1,
        afterUnmount: 0,
      });
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
      vi.useRealTimers();
    }
  });

  it("leave focus in the box being typed in when a call comes back to waiting, is decided elsewhere, or its card changes shape", async () => {
    const { step, changed } = await shown([issue, visit]);
    await press("Approve: Create issue");
    document.querySelector("input")?.focus();
    const [first, second] = step.calls;
    if (first === undefined || second === undefined) {
      throw new Error("Two calls");
    }
    // Refused as it ran: the call waits again, its answers back.
    first.state = "waiting";
    first.reason = "permission.denied";
    await changed();
    const refused = {
      focus: focused(),
      back: button("Approve: Create issue").textContent,
    };
    // Decided in another tab.
    second.state = "decided";
    await changed();
    const elsewhere = focused();
    // The step goes on to one of a single call: the card changes shape.
    step.step = "call-2";
    step.calls = [{ id: visit.id, state: "waiting", reason: null }];
    await changed();

    expect({ refused, elsewhere, reshaped: focused() }).toStrictEqual({
      refused: { focus: "Ask Grasp", back: "Approve" },
      elsewhere: "Ask Grasp",
      reshaped: "Ask Grasp",
    });
  });
});
