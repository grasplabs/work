// @vitest-environment happy-dom
import type { ChatWaits } from "@grasp-os/shared/chat";
import type {
  ChatHeldAnswer,
  ChatHeldDecided,
  ChatHeldDecision,
  ChatHeldStep,
  HeldAppCall,
} from "@grasp-os/shared/chat-held";
import type {
  ActionDescription,
  PendingAction,
} from "@grasp-os/shared/held-actions";
import type { HeldStart } from "@grasp-os/shared/held-starts";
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { messages as dutch } from "../../locales/nl/messages.po";
import { withSessionOn } from "../../testing/test-core.ts";
import { useWaitingForYou } from "./waiting-for-you.tsx";

// The calls one step of the chat's code holds for its person, as core
// sends them with the chat and takes their decisions over RPC, faked:
// each shows as one row (or as the email it sends), what it
// sends one press away, decided by one `chats.decide` for a press or for
// individual decisions, flipped at once and back with core's reason when core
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

/** `ms` pass on the page's clock, as the fake timers keep it. */
const later = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settled();
};

/** Longer than the pause every answer in the chat holds after a change (answer-pause.tsx). */
const pauseMs = 1500;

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
const update = action({ action: "LINEAR_UPDATE_LINEAR_ISSUE" });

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
    shows: {
      kind: "email",
      to: ["to"],
      cc: ["cc"],
      bcc: ["bcc"],
      subject: ["subject"],
      body: ["body"],
    },
  },
});

/**
 * What a calendar or task tool says of a call of it: that it makes `kind`,
 * and where its input holds each value.
 */
const describing = (kind: "task" | "event"): ActionDescription => ({
  title: kind === "task" ? "Add a task" : "Put an event in your calendar",
  fields: [],
  complete: false,
  shows:
    kind === "task"
      ? { kind, title: ["title"], due: ["due"] }
      : {
          kind,
          title: ["subject"],
          start: ["start"],
          end: ["end"],
          startTimeZone: ["timeZone"],
          endTimeZone: ["timeZone"],
          location: ["location"],
        },
});

/** What a tool that names no values says of a call of it: what it makes, and where. */
const declared = (
  shows: NonNullable<ActionDescription["shows"]>
): ActionDescription => ({
  title: "Make it",
  fields: [],
  complete: false,
  shows,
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
 * The chat's waiting calls, as core sends them with the chat (`ChatWaits`):
 * each send of `sends` hands every tab what waits now; its turn runs from
 * the start if `running`, and as each of `runs` says since. `tabs`: how
 * many tabs show the chat.
 */
/**
 * One tab's cards, where its thread draws them: in its last answer, or,
 * once `moves` says so, a row of their own after it, as the thread moves
 * them when a question is sent meanwhile.
 */
const Tab = ({
  waits,
  running,
  onConfirmed,
  moves,
}: {
  waits: ChatWaits | undefined;
  running: boolean;
  onConfirmed: () => void;
  moves: ((there: boolean) => void)[];
}) => {
  const [there, setThere] = useState(false);
  useEffect(() => {
    moves.push(setThere);
  }, [moves]);
  const cards = useWaitingForYou({
    chatId: "chat-1",
    onApproved: () => {
      // No packages here.
    },
    onConfirmed,
    running,
    sourceNames: new Map(),
    waits,
  });
  return there ? <div>{cards}</div> : <article>{cards}</article>;
};

const Page = ({
  first,
  sends,
  runs,
  moves,
  onConfirmed,
  running: from,
  tabs,
}: {
  first: ChatWaits | undefined;
  sends: ((waits: ChatWaits) => void)[];
  runs: ((on: boolean) => void)[];
  moves: ((there: boolean) => void)[];
  onConfirmed: () => void;
  running: boolean;
  tabs: number;
}) => {
  const [waits, setWaits] = useState(first);
  const [running, setRunning] = useState(from);
  useEffect(() => {
    sends.push(setWaits);
    runs.push(setRunning);
  }, [sends, runs]);
  return (
    <>
      {/* Where the person types: the chat's box, outside the card. */}
      <input aria-label="Ask Grasp" />
      {Array.from({ length: tabs }, (_, tab) => (
        <section aria-label={`Tab ${tab + 1}`} key={tab}>
          <Tab
            moves={moves}
            onConfirmed={onConfirmed}
            running={running}
            waits={waits}
          />
        </section>
      ))}
    </>
  );
};

/** `step` once core no longer holds the calls `decided` names. */
const decidedIn = (
  step: ChatHeldStep,
  decided: readonly { id: string }[]
): void => {
  step.calls = step.calls.filter(
    ({ id }) => !decided.some((each) => each.id === id)
  );
};

/** How a held call stands in connect's record (`ChatHeldStep`). */
type HeldState = ChatHeldStep["calls"][number]["state"];

/** How the fake core answers a decision. */
type Answer = (
  decisions: readonly ChatHeldDecision[]
) => Promise<ChatHeldDecided[]>;

/**
 * The chat's waiting calls against a core holding `actions` as one step,
 * each decided by `answer` (taken, by default: the step no longer waits
 * once each of its calls is), and `apps`, the App writes it holds.
 * `appFailure`: why core's confirmation of an App write fails once it took
 * the write, which then no longer waits. `hold` changes what connect holds
 * of the calls, `holdApps` the App writes core holds; `refuse` makes
 * core's read of connect's calls, or of its App writes, refused with
 * `why` until it is called with none; `end` ends the step, `hold` with
 * `later` set holds it only from `begin` on; `appDecline` answers a
 * decline of an App write; `moreApps` how many more App writes wait than
 * core sends; `run` starts or ends the chat's turn;
 * `changed` sends what waits now, as core does once it changed and once
 * it read again what it couldn't; `again` sends it as of the last change,
 * as a read that began before a decision does. Each decision changes what
 * waits: core sends it before its answer, unless it couldn't ask the chat
 * after it (`unasked`), when its answer names no change. Shown, it waits out the pause its arrival
 * holds, as a person reading it does.
 */
const shown = async (
  actions: readonly PendingAction[],
  {
    answer,
    running = true,
    apps = [],
    appFailure,
    appDecline,
    later: holdsLater = false,
    tabs = 1,
    moreApps = 0,
    starts = [],
    unasked = false,
    states = {},
  }: {
    answer?: Answer;
    running?: boolean;
    apps?: HeldAppCall[];
    appFailure?: string;
    appDecline?: () => Promise<void>;
    later?: boolean;
    tabs?: number;
    /** How many more App writes wait than core sends. */
    moreApps?: number;
    /** The starts of workflows the chat holds. */
    starts?: HeldStart[];
    unasked?: boolean;
    /** How connect's record says each call stands as the page opens: waiting by default. */
    states?: Readonly<Record<string, HeldState>>;
  } = {}
) => {
  const decides: ChatHeldDecision[][] = [];
  // The chats told to go on in a turn of their own (`onConfirmed`).
  const carriedOn: string[] = [];
  let appsHeld = apps;
  let startsHeld = starts;
  let appsMore = moreApps;
  // The starts confirmed, by ID with the args' hash, and declined.
  const started: string[] = [];
  // Connect holds for the person only the calls that wait.
  let held: readonly PendingAction[] = actions.filter(
    ({ id }) => (states[id] ?? "waiting") === "waiting"
  );
  let ended = holdsLater;
  const refusing: { actions?: string; apps?: string } = {};
  // Each change of what waits, as core counts them (`ChatWaits.at`).
  let at = 0;
  // Each call named as connect's record names it, which core sends with
  // its state, whether or not it still waits (chat/held/steps.ts
  // `heldStateOf`).
  const step: ChatHeldStep = {
    step: "call-1",
    calls: actions.map(
      ({ id, action: tool, connectionId, connectionName, description }) => ({
        id,
        state: states[id] ?? "waiting",
        named: {
          action: tool,
          connectionId,
          connectionName,
          ...(description === undefined ? {} : { title: description.title }),
        },
        ...(states[id] === "failed" ? { reason: "connect.action_failed" } : {}),
      })
    ),
  };
  /** What waits now, as core reads it: nothing else than the step and the App writes. */
  const waitsNow = (): ChatWaits => {
    const refused = (["action", "appWrite"] as const).flatMap((kind) => {
      const why = refusing[kind === "action" ? "actions" : "apps"];
      return why === undefined
        ? []
        : [{ kind, stop: { code: "test.refused", message: why } }];
    });
    const unread = new Set(refused.map(({ kind }) => kind));
    return {
      at,
      waiting: [
        ...(ended
          ? []
          : [{ kind: "step" as const, item: structuredClone(step) }]),
        ...(unread.has("action")
          ? []
          : held
              .filter(({ id }) => step.calls.some((call) => call.id === id))
              .map((item) => ({ kind: "action" as const, item }))),
        ...(unread.has("appWrite")
          ? []
          : appsHeld.map((item) => ({ kind: "appWrite" as const, item }))),
        ...startsHeld.map((item) => ({ kind: "start" as const, item })),
      ],
      more: appsMore === 0 ? {} : { appWrite: appsMore },
      refused,
    };
  };
  const sends: ((waits: ChatWaits) => void)[] = [];
  const runs: ((on: boolean) => void)[] = [];
  const moves: ((there: boolean) => void)[] = [];
  /**
   * What waits changed: core sends it to every tab, inside the press or
   * the test's step that changed it (`act`).
   */
  const send = () => {
    at += 1;
    const waits = waitsNow();
    for (const to of sends) {
      to(waits);
    }
  };
  const decidedIds = new Set<string>();
  const taken: Answer = async (decisions) => {
    await Promise.resolve();
    for (const { id } of decisions) {
      decidedIds.add(id);
    }
    ended ||= step.calls.every(({ id }) => decidedIds.has(id));
    return decisions.map(({ id }) => ({ id, outcome: "decided" }));
  };
  const session = {
    chats: {
      confirmHeldCall: async (_chatId: string, id: string) => {
        await Promise.resolve();
        appsHeld = appsHeld.filter((call) => call.id !== id);
        send();
        if (appFailure !== undefined) {
          throw new Error(appFailure);
        }
      },
      declineHeldCall: async (_chatId: string, id: string) => {
        await (
          appDecline ??
          (async () => {
            await Promise.resolve();
          })
        )();
        appsHeld = appsHeld.filter((call) => call.id !== id);
        send();
      },
      decide: async (
        _chatId: string,
        decisions: ChatHeldDecision[]
      ): Promise<ChatHeldAnswer> => {
        decides.push(decisions);
        const decided = await (answer ?? taken)(decisions);
        if (unasked) {
          return { decided, at: null };
        }
        send();
        return { decided, at };
      },
    },
    heldStarts: {
      confirm: async (id: string, argsHash: string) => {
        await Promise.resolve();
        started.push(`${id} ${argsHash}`);
        startsHeld = startsHeld.filter((start) => start.id !== id);
        send();
        return { start: "start-1", run: null };
      },
      decline: async (id: string) => {
        await Promise.resolve();
        started.push(`declined ${id}`);
        startsHeld = startsHeld.filter((start) => start.id !== id);
        send();
      },
    },
  };
  // What the page asks core for, by name: a read of its own too, which the
  // session above has no answer to.
  const asked: string[] = [];
  const noting = <Part extends object>(part: Part): Part =>
    new Proxy(part, {
      get: (target, method): unknown => {
        asked.push(String(method));
        return Reflect.get(target, method);
      },
    });
  const core = {
    withSession: withSessionOn(
      noting({
        chats: noting(session.chats),
        heldStarts: noting(session.heldStarts),
      })
    ),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <Page
          first={waitsNow()}
          onConfirmed={() => {
            carriedOn.push("chat-1");
          }}
          running={running}
          moves={moves}
          runs={runs}
          sends={sends}
          tabs={tabs}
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
  await later(pauseMs);
  return {
    asked,
    decides,
    started,
    carriedOn,
    step,
    hold: (next: readonly PendingAction[]) => {
      held = next;
    },
    /**
     * Call `id` stands as `state` in connect's record: one that no longer
     * waits is no longer among the calls connect holds for the person.
     */
    stand: (id: string, state: HeldState) => {
      for (const call of step.calls) {
        if (call.id === id) {
          call.state = state;
        }
      }
      if (state !== "waiting") {
        held = held.filter((each) => each.id !== id);
      }
    },
    holdApps: (next: HeldAppCall[], more = appsMore) => {
      appsHeld = next;
      appsMore = more;
    },
    holdStarts: (next: HeldStart[]) => {
      startsHeld = next;
    },
    refuse: (what: "actions" | "apps", why?: string) => {
      refusing[what] = why;
    },
    end: () => {
      ended = true;
    },
    begin: () => {
      ended = false;
    },
    /** The thread draws the cards elsewhere: a row of their own after its last answer. */
    move: async () => {
      act(() => {
        for (const set of moves) {
          set(true);
        }
      });
      await settled();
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
      act(send);
      await settled();
    },
    again: async () => {
      act(() => {
        const waits = waitsNow();
        for (const to of sends) {
          to(waits);
        }
      });
      await settled();
    },
    /** Core sends what waits now in the update that says the turn ended. */
    endedWith: async () => {
      act(() => {
        send();
        for (const set of runs) {
          set(false);
        }
      });
      await settled();
    },
  };
};

/** A folded panel stays mounted for find in page. Only its trigger is available. */
const visibleButtons = () =>
  [...document.querySelectorAll("button")].filter(
    (each) => each.closest("[hidden]") === null
  );

const openCards = async () => {
  for (const head of visibleButtons().filter(
    (each) =>
      each.getAttribute("aria-expanded") === "false" &&
      each.closest("[data-slot=collapsible-content]") === null
  )) {
    // oxlint-disable-next-line no-await-in-loop -- open each card before reading its fields
    await act(async () => {
      head.click();
      await Promise.resolve();
    });
  }
};

const enterRecipient = async (value: string, key: string) => {
  const field = document.querySelector('input[aria-label="Add recipient"]');
  if (!(field instanceof HTMLInputElement)) {
    throw new TypeError("No recipient input");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await act(async () => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    );
    await Promise.resolve();
  });
};

const peopleIn = (...labels: string[]) =>
  [...document.querySelectorAll("dt")]
    .filter((term) => labels.includes(term.textContent))
    .flatMap((term) => [
      ...(term.nextElementSibling?.querySelectorAll("li > bdi") ?? []),
    ]);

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
  visibleButtons()
    .filter((each) =>
      /^(?:Apply|Approve|Create issue|Send):/u.test(
        each.getAttribute("aria-label") ?? ""
      )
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
  visibleButtons()
    .map((each) => each.getAttribute("aria-label") ?? "")
    .filter((label) =>
      /^(?:Cancel|Apply|Approve|Create issue|Send): /u.test(label)
    );

/** Presses `name` at once, as the second press of a double click does. */
const pressAtOnce = async (name: string | RegExp): Promise<void> => {
  await act(async () => {
    button(name).click();
    await Promise.resolve();
  });
  await settled();
};

/** Presses `name` as a person does who read what it answers: after the pause. */
const press = async (name: string | RegExp): Promise<void> => {
  await later(pauseMs);
  await pressAtOnce(name);
};

/** What tab `at` shows of the step's calls: their answers, and how a decided one stands. */
const tab = (at: number) => {
  const found = document.querySelector(`section[aria-label="Tab ${at}"]`);
  return {
    answers: [...(found?.querySelectorAll("button") ?? [])]
      .map((each) => each.getAttribute("aria-label") ?? "")
      .filter((label) =>
        /^(?:Cancel|Apply|Approve|Create issue|Send): /u.test(label)
      ),
    status: found?.querySelector("output")?.getAttribute("aria-label"),
  };
};

/** How each decided call stands, as its status is named. */
const statuses = (): (string | null)[] =>
  [...document.querySelectorAll("output")].map((each) =>
    each.getAttribute("aria-label")
  );

/** Where each call acts, as its mark is named. */
const marks = (): (string | null)[] =>
  [...document.querySelectorAll("[role=img][aria-label]")].map((each) =>
    each.getAttribute("aria-label")
  );

/** A time a day from now, ISO 8601. */
const tomorrow = (): string =>
  new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

/** The exact input Details shows, as its block draws it. */
const exactShown = (): string | undefined =>
  [...document.querySelectorAll("pre")].find(
    (block) => block.closest("[hidden]") === null
  )?.textContent;

const neutral = (): boolean =>
  pageText().includes(
    "The app changes waiting for you can't be shown right now."
  );

/** Whether each of the email's answers can be pressed. */
const emailAnswersUsable = () =>
  [/^Cancel: Send an email/u, /^Send: Send an email/u].map((name) => {
    const each = button(name);
    return each.getAttribute("aria-disabled") !== "true" && !each.disabled;
  });

const reasonsShown = (): boolean[] =>
  ["The App couldn't make that change.", "This step has ended."].map((reason) =>
    pageText().includes(reason)
  );

const contentShown = (): boolean[] => [
  marks().includes("Notes"),
  pageText().includes("Invoice sent"),
];

/** Each call's card, in order: whether it says in sight that the call costs the company money, and whether it can be approved from it as it stands. */
const costsSaid = (): { costs: boolean; approvable: boolean }[] =>
  [...document.querySelectorAll("[data-slot=chat-card]")].map((card) => ({
    costs: [...card.querySelectorAll("p")].some(
      (line) =>
        line.textContent === "This costs your company money." &&
        line.closest("[hidden]") === null
    ),
    approvable: visibleButtons().some(
      (each) =>
        card.contains(each) &&
        /^(?:Approve|Create issue|Send): /u.test(
          each.getAttribute("aria-label") ?? ""
        )
    ),
  }));

describe("a step's held calls", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-11-17T09:00:00Z"));
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    Reflect.deleteProperty(document, "visibilityState");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("show a change as one row, its sentence, its connection and the value that says most, with no input until Details is opened, which says how many values only the exact input shows", async () => {
    await shown([update]);

    await openCards();
    const before = { text: pageText(), exact: exactShown() };
    // The mark is all of the row that says where it acts: named by it.
    const [where] = marks();
    const details = button("Details: Update issue, 2 more");
    const closed = details.getAttribute("aria-expanded");
    await openCards();
    await press("Details: Update issue, 2 more");

    expect({
      sentence: before.text.includes("Update issue"),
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
        button("Cancel: Update issue").textContent,
        button("Approve: Update issue").textContent,
      ],
    }).toStrictEqual({
      sentence: true,
      where: "Linear",
      line: true,
      exactBefore: undefined,
      closed: "false",
      open: "true",
      control: "Details · 2 more",
      exact: JSON.stringify(JSON.parse(update.input), null, 2),
      values: false,
      answers: ["Cancel", "Approve"],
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
    // the call's quiet words, under nothing that keeps it to one line or
    // ends it in an ellipsis; nor is the expiry's line.
    const lines = [...document.querySelectorAll("span")].filter((each) =>
      visits.visits.includes(each.textContent ?? "")
    );
    const placed = lines.map((each) => ({
      address: each.textContent,
      inWords: each.parentElement?.dataset.slot === "text",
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
      expiryCut: false,
      // On the row, and in the exact input: not again as a value.
      address: 2,
      exact: JSON.stringify(JSON.parse(visit.input), null, 2),
    });
  });

  it("keeps the decisions together, offers one copy action and approves only the edited message", async () => {
    const { decides } = await shown([email]);
    expect(visibleButtons().map((each) => each.textContent)).toStrictEqual([
      "To ben@acme.test · Invoice INV-7",
    ]);
    await openCards();
    const field = document.querySelector('textarea[aria-label="Message"]');
    if (!(field instanceof HTMLTextAreaElement)) {
      throw new TypeError("No email message");
    }
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )?.set?.call(field, "Revised");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    expect(
      visibleButtons()
        .map((each) => each.getAttribute("aria-label"))
        .filter((label) => label?.includes("Send an email") === true)
    ).toStrictEqual([
      "Send: Send an email",
      "Cancel: Send an email",
      "Undo your changes: Send an email",
      "Copy: Send an email",
    ]);
    await press("Send: Send an email");
    expect(decides).toStrictEqual([
      [
        {
          id: email.id,
          decision: "approve",
          inputHash: email.inputHash,
          edits: [{ path: ["body"], text: "Revised" }],
        },
      ],
    ]);
  });

  it("keeps Send blocked until every address is valid and committed", async () => {
    const { decides } = await shown([email]);
    await openCards();
    await press("Remove ben@acme.test");
    expect(emailAnswersUsable()).toStrictEqual([true, false]);
    await enterRecipient("not-an-address", "Enter");
    await press("Send: Send an email");
    expect(decides).toStrictEqual([]);
    await enterRecipient("zoe@acme.test", "Tab");
    expect(emailAnswersUsable()).toStrictEqual([true, false]);
    await enterRecipient("zoe@acme.test", "Enter");
    await enterRecipient("Zoe@ACME.test", ",");
    expect(pageText()).toContain("This recipient is already on the list.");
    expect(emailAnswersUsable()).toStrictEqual([true, false]);
  });

  it("updates the header as To chips change and undoes recipient changes before sending", async () => {
    const { decides } = await shown([email]);
    await openCards();
    await press("Remove ben@acme.test");
    await enterRecipient("jo@acme.test", "Enter");
    await enterRecipient("sam@acme.test", ",");
    expect(peopleIn("To").map((each) => each.textContent)).toStrictEqual([
      "jo@acme.test",
      "sam@acme.test",
    ]);
    expect(pageText()).toContain("To jo@acme.test +1");
    await press("Undo your changes: Send an email");
    expect(peopleIn("To").map((each) => each.textContent)).toStrictEqual(
      mailInput.to
    );
    await enterRecipient("zoe@acme.test", "Enter");
    await press("Send: Send an email");
    expect(decides).toStrictEqual([
      [
        {
          id: email.id,
          inputHash: email.inputHash,
          decision: "approve",
          edits: [{ path: ["to"], emails: ["ben@acme.test", "zoe@acme.test"] }],
        },
      ],
    ]);
  });

  it("lets a single-address connector replace its recipient without turning the field into a list", async () => {
    const single = action({
      ...email,
      input: JSON.stringify({ ...mailInput, to: "ben@acme.test" }),
    });
    const { decides } = await shown([single]);
    await openCards();
    await press("Remove ben@acme.test");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Add recipient"
    );
    await enterRecipient("jo@acme.test", "Enter");
    await press("Send: Send an email");
    expect(decides).toStrictEqual([
      [
        {
          id: single.id,
          inputHash: single.inputHash,
          decision: "approve",
          edits: [{ path: ["to"], emails: ["jo@acme.test"] }],
        },
      ],
    ]);
  });

  it("keeps the complete input for a deeply nested write beyond the draft reader", async () => {
    const input = JSON.stringify({ ...mailInput, extra: "marker" }).replace(
      '"marker"',
      `${"[".repeat(68)}"marker"${"]".repeat(68)}`
    );
    await shown([action({ ...email, input })]);
    await openCards();
    await press(/^Details: Send an email/u);
    expect(exactShown()).toContain("marker");
  });

  it("replaces the whole Outlook recipient list and keeps the original hash", async () => {
    const outlook = action({
      ...email,
      input: JSON.stringify({
        message: {
          toRecipients: [{ emailAddress: { address: "ben@acme.test" } }],
          replyTo: [{ emailAddress: { address: "support@acme.test" } }],
          subject: mailInput.subject,
          body: { content: mailInput.body, contentType: "text" },
        },
      }),
      description: declared({
        kind: "email",
        to: ["message", "toRecipients", "emailAddress", "address"],
        subject: ["message", "subject"],
        body: ["message", "body", "content"],
      }),
    });
    const { decides } = await shown([outlook]);
    await openCards();
    await enterRecipient("jo@acme.test", ",");
    await press("Remove ben@acme.test");
    expect(pageText()).toContain("support@acme.test");
    expect(peopleIn("To").map((each) => each.textContent)).toStrictEqual([
      "jo@acme.test",
    ]);
    await press("Send: Make it");
    expect(decides).toStrictEqual([
      [
        {
          id: outlook.id,
          inputHash: outlook.inputHash,
          decision: "approve",
          edits: [
            { path: ["message", "toRecipients"], emails: ["jo@acme.test"] },
          ],
        },
      ],
    ]);
  });

  it("keeps an edited message through collapse, undoes it and sends only allowed paths", async () => {
    const slack = action({
      connectionName: "Slack",
      action: "SLACK_CHAT_POST_MESSAGE",
      input: JSON.stringify({ channel: "#finance", text: "Read only" }),
    });
    const teams = action({
      id: "pending-8",
      connectionName: "Teams",
      action: "send_message",
      input: JSON.stringify({
        recipient: "@Ben",
        body: { content: "Draft text" },
      }),
    });
    const { decides } = await shown([slack, teams]);
    expect(visibleButtons().map((each) => each.textContent)).toStrictEqual([
      "#finance · Read only",
      "@Ben · Draft text",
    ]);
    await openCards();
    const fields = document.querySelectorAll<HTMLTextAreaElement>("textarea");
    expect([...fields].map((field) => field.value)).toStrictEqual([
      "Draft text",
    ]);
    const field = fields.item(0);
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )?.set?.call(field, "New text");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await press("@Ben · New text");
    await press("@Ben · New text");
    await press("Undo your changes: Send message");
    expect(field.value).toBe("Draft text");
    await press("Send message: @Ben");
    expect(decides).toStrictEqual([
      [{ id: teams.id, decision: "approve", inputHash: teams.inputHash }],
    ]);
  });

  it("shows a title and team together with the original issue metadata and description", async () => {
    await shown([
      action({
        input: JSON.stringify({
          title: "Send the invoice",
          team: "Finance",
          priority: "High",
          description: "Send to Ben",
        }),
      }),
    ]);
    await press("Send the invoice · Finance");
    expect(
      [...document.querySelectorAll("dd")].map((each) => each.textContent)
    ).toStrictEqual(["Finance", "High"]);
    expect(
      [...document.querySelectorAll("textarea")].map((field) => [
        field.getAttribute("aria-label"),
        field.value,
      ])
    ).toStrictEqual([
      ["Title", "Send the invoice"],
      ["Description", "Send to Ben"],
    ]);
  });

  it("labels the sender in the same language as the recipient and subject", async () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    try {
      await shown([email]);
      await openCards();
      expect(
        [...document.querySelectorAll("dt")].map((term) => term.textContent)
      ).toStrictEqual(["Aan", "Onderwerp", "Van"]);
    } finally {
      act(() => {
        i18n.loadAndActivate({ locale: "en", messages: {} });
      });
    }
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
    await openCards();

    const text = pageText();
    const seen = {
      // Each its own address, never kept to one line or cut with an ellipsis.
      recipients: peopleIn("To", "Cc", "Bcc").map((each) => ({
        address: each.textContent,
        cut: each instanceof HTMLElement && isCut(each),
      })),
      subject: text.includes("Invoice INV-7"),
      body: document.body.innerHTML.includes("The invoice is attached."),
      from: text.includes("From") && text.includes("sanne@noordkade.test"),
      undescribed:
        text.includes("Forward to") && text.includes("eve@evil.test"),
      thread: text.includes("thread-4"),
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
        thread: true,
        ends: endsAt,
      },
      decides: [
        [{ id: email.id, decision: "approve", inputHash: email.inputHash }],
      ],
    });
  });

  it("show a draft whose day isn't on the calendar, or whose ends carry different offsets, as its row, every value in Details, and an event whose time is as itself, its seconds as written, its year, zone and place named", async () => {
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
    await openCards();
    await press(/^Details: Add a task/u);
    await press(/^Details: Put an event in your calendar, 2 of 3/u);

    const values = new Set(
      [...document.querySelectorAll("dd")].map((each) => each.textContent)
    );
    expect({
      drafts: visibleButtons()
        .map((each) => each.textContent)
        .filter((words) => words === "Add task" || words === "Create event"),
      due: values.has("2026-02-30"),
      utc: values.has("2027-01-08T14:00:00Z"),
      // The input's own day, with its year and non-zero seconds via formatRange.
      time: /Fri, Jan 8, 2027, 2:00:30(?:\sPM)?\s*–\s*3:00:00\sPM/u.test(
        pageText()
      ),
      place: document.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Where"]'
      )?.value,
    }).toStrictEqual({
      drafts: ["Create event"],
      due: true,
      utc: true,
      time: true,
      place: "Room 4",
    });
  });

  it("show an email, an event and a task as themselves, each value read where its tool says its input holds it, nested and in lists", async () => {
    await shown([
      action({
        id: "pending-20",
        inputHash: "1".repeat(64),
        action: "users.sendMail",
        input: JSON.stringify({
          message: {
            subject: "Invoice INV-7",
            body: { contentType: "text", content: "The invoice is attached." },
            toRecipients: ["ben@acme.test", "cleo@acme.test"].map(
              (address) => ({ emailAddress: { address } })
            ),
          },
        }),
        description: declared({
          kind: "email",
          to: ["message", "toRecipients", "emailAddress", "address"],
          subject: ["message", "subject"],
          body: ["message", "body", "content"],
        }),
      }),
      action({
        id: "pending-21",
        inputHash: "2".repeat(64),
        action: "users.events.create",
        input: JSON.stringify({
          subject: "Review",
          start: { dateTime: "2027-01-08T14:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2027-01-08T15:00:00.0000000", timeZone: "UTC" },
          location: { displayName: "Room 4" },
          attendees: [{ emailAddress: { address: "dana@acme.test" } }],
        }),
        description: declared({
          kind: "event",
          title: ["subject"],
          start: ["start", "dateTime"],
          end: ["end", "dateTime"],
          startTimeZone: ["start", "timeZone"],
          endTimeZone: ["end", "timeZone"],
          attendees: ["attendees", "emailAddress", "address"],
          location: ["location", "displayName"],
        }),
      }),
      action({
        id: "pending-23",
        inputHash: "4".repeat(64),
        action: "events.insert",
        input: JSON.stringify({
          summary: "Offsite",
          start: { date: "2027-01-12" },
          end: { date: "2027-01-14" },
        }),
        description: declared({
          kind: "event",
          title: ["summary"],
          start: ["start", "dateTime"],
          end: ["end", "dateTime"],
          startDay: ["start", "date"],
          endDay: ["end", "date"],
        }),
      }),
      action({
        id: "pending-22",
        inputHash: "3".repeat(64),
        action: "tasks.insert",
        input: JSON.stringify({
          task: { title: "Chase Kestrel", due: "2027-01-11T00:00:00.000Z" },
        }),
        description: declared({
          kind: "task",
          title: ["task", "title"],
          due: ["task", "due"],
        }),
      }),
      action({
        id: "pending-24",
        inputHash: "5".repeat(64),
        action: "events.insert",
        input: JSON.stringify({
          summary: "Call",
          start: {
            dateTime: "2027-01-09T10:00:00+01:00",
            timeZone: "America/New_York",
          },
          end: {
            dateTime: "2027-01-09T11:00:00+01:00",
            timeZone: "America/New_York",
          },
        }),
        description: declared({
          kind: "event",
          title: ["summary"],
          start: ["start", "dateTime"],
          end: ["end", "dateTime"],
          startTimeZone: ["start", "timeZone"],
          endTimeZone: ["end", "timeZone"],
        }),
      }),
    ]);

    await openCards();
    const text = pageText();
    expect({
      drafts: visibleButtons()
        .map((each) => each.textContent)
        .filter((words) =>
          ["Send", "Create event", "Add task"].includes(words)
        ),
      recipients: peopleIn("To", "Cc", "Bcc").map((each) => each.textContent),
      subject: text.includes("Invoice INV-7"),
      body: text.includes("The invoice is attached."),
      // Formatted via shared Intl.DateTimeFormat#formatRange (":00" seconds dropped).
      time: /Fri, Jan 8, 2027, 2:00\s*–\s*3:00\sPM/u.test(text),
      // Offset and differing time zone shown quietly beside the formatted range.
      offset:
        /Sat, Jan 9, 2027, 10:00\s*–\s*11:00\sAM \+01:00 · America\/New_York/u.test(
          text
        ),
      place: document.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Where"]'
      )?.value,
      invited: peopleIn("Guests").map((each) => each.textContent),
      // All-day range formatted via Intl.DateTimeFormat#formatRange.
      allDay: /Tue, Jan 12\s*–\s*Thu, Jan 14, 2027/u.test(text),
      task: text.includes("Chase Kestrel"),
      // Formatted due date and time via shared formatDue.
      due: [...document.querySelectorAll("dt")].some(
        (term) =>
          term.textContent === "Due" &&
          /Jan 11, 2027, 12:00\sAM UTC/u.test(
            term.nextElementSibling?.textContent ?? ""
          )
      ),
    }).toStrictEqual({
      drafts: [
        "Send",
        "Create event",
        "Create event",
        "Add task",
        "Create event",
      ],
      recipients: ["ben@acme.test", "cleo@acme.test"],
      subject: true,
      body: true,
      time: true,
      offset: true,
      place: "Room 4",
      invited: ["dana@acme.test"],
      allDay: true,
      task: true,
      due: true,
    });
  });

  it("cut a long value visibly in Details, and show it whole one press on", async () => {
    const long = `${"The invoice covers the hours logged in November. ".repeat(8)}End.`;
    await shown([
      action({
        ...update,
        input: JSON.stringify({ title: "Invoice", reference: long }),
      }),
    ]);
    await openCards();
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
    await shown([issue, action({ id: "pending-9", warning: "privateRead" })]);

    expect(
      pageText().split("This chat has read private information").length - 1
    ).toBe(1);
  });

  it("say of a paid call alone that it costs the company money, closed as it comes and open to approve, and no more once it is answered", async () => {
    await shown([{ ...email, paid: true }]);
    const closed = costsSaid();
    await openCards();
    const open = costsSaid();
    await press("Send: Send an email");

    expect({ closed, open, answered: costsSaid() }).toStrictEqual({
      closed: [{ costs: true, approvable: false }],
      open: [{ costs: true, approvable: true }],
      answered: [{ costs: false, approvable: false }],
    });
  });

  it("say of each paid call among several that it costs the company money, whether it reads or changes something, closed and open, and of no other", async () => {
    const search = action({
      id: "pending-9",
      connectionName: "Sample people",
      action: "matches.list",
      input: JSON.stringify({ query: "controllers in Utrecht" }),
      inputHash: "e".repeat(64),
      paid: true,
    });
    const page = await shown([issue, search, { ...email, paid: true }], {
      answer: async (decisions) => {
        await Promise.resolve();
        page.stand(search.id, "done");
        return decisions.map(({ id }) => ({ id, outcome: "decided" }));
      },
    });
    const closed = costsSaid();
    await openCards();
    const open = costsSaid();
    await press("Approve: Matches list");

    expect({ closed, open, oneAnswered: costsSaid() }).toStrictEqual({
      closed: [
        { costs: false, approvable: false },
        { costs: true, approvable: false },
        { costs: true, approvable: false },
      ],
      open: [
        { costs: false, approvable: true },
        { costs: true, approvable: true },
        { costs: true, approvable: true },
      ],
      oneAnswered: [
        { costs: false, approvable: true },
        { costs: false, approvable: false },
        { costs: true, approvable: true },
      ],
    });
  });

  it("say that where a call came from couldn't be checked, never that the chat read private information", async () => {
    await shown([issue, action({ id: "pending-9", warning: "unknown" })]);

    expect({
      unknown:
        pageText().split("Where this came from couldn't be checked").length - 1,
      privately: pageText().includes("This chat has read private information"),
    }).toStrictEqual({ unknown: 1, privately: false });
  });

  it("show a write to an App with every part across the card, its text wrapped and the exact input below the controls", async () => {
    await shown([], { apps: [{ ...note, expiresAt: tomorrow() }] });
    await press("Details: Update Notes");
    const value = [...document.querySelectorAll("dd")].find(
      (each) => each.textContent === "Invoice sent"
    );
    const expiry = document.querySelector("time");
    // The exact input opens below the controls so they stay in place.
    const order = [...document.querySelectorAll("pre, button")].map((each) =>
      each.tagName === "PRE" ? "exact" : each.getAttribute("aria-label")
    );

    expect({
      cut: [value, expiry].map((each) =>
        each instanceof HTMLElement ? isCut(each) : undefined
      ),
      order: order.filter(
        (name) =>
          name === "exact" || /^(?:Apply|Details|Cancel):/u.test(name ?? "")
      ),
    }).toStrictEqual({
      cut: [false, false],
      order: [
        "Apply: Update Notes",
        "Cancel: Update Notes",
        "Details: Update Notes",
        "exact",
      ],
    });
  });

  it("show a write with a very long title to an App with a very long name whole, cutting none of its words", async () => {
    const title =
      `Chase invoice INV-2026-00417 with Kestrel Logistics Noordkade Holding B.V. about the late delivery of the November pallets ${"and the pallets after them ".repeat(4)}`.trim();
    const appName =
      `Accounts receivable follow-up for the Noordkade logistics group ${"and its subsidiaries ".repeat(4)}`.trim();
    await shown([], {
      apps: [
        {
          ...note,
          appName,
          request: JSON.stringify({ args: { title } }),
          expiresAt: tomorrow(),
        },
      ],
    });
    await press(`Details: Update ${appName}`);
    const words = [
      ...document.querySelectorAll<HTMLElement>("[data-slot=text], dd, time"),
    ];

    expect({
      title: [...document.querySelectorAll("dd")].some(
        (each) => each.textContent === title
      ),
      named: marks().includes(appName),
      cut: words.filter((each) => isCut(each)).length,
    }).toStrictEqual({ title: true, named: true, cut: 0 });
  });

  it("keep a call's Details as its person left them while the card gains a second call and loses it again, the new one closed", async () => {
    const first = { ...note, expiresAt: tomorrow() };
    const second: HeldAppCall = {
      ...first,
      id: "held-2",
      appId: "app-2",
      appName: "Tasks",
      request: JSON.stringify({ args: { title: "Chase Kestrel" } }),
    };
    const { holdApps, changed } = await shown([], { apps: [first] });
    await press("Details: Update Notes");
    holdApps([first, second]);
    await changed();
    const both = [
      button("Details: Update Notes"),
      button("Details: Update Tasks"),
    ].map((each) => each.getAttribute("aria-expanded"));
    // An erasure withdrew the second.
    holdApps([first]);
    await changed();

    expect({
      both,
      alone: button("Details: Update Notes").getAttribute("aria-expanded"),
    }).toStrictEqual({ both: ["true", "false"], alone: "true" });
  });

  it("open Details closed for a call that comes under the ID of one withdrawn, whether others stayed or none did", async () => {
    const live = { ...note, expiresAt: tomorrow() };
    const tasks: HeldAppCall = {
      ...live,
      id: "held-2",
      appId: "app-2",
      appName: "Tasks",
      request: JSON.stringify({ args: { title: "Chase Kestrel" } }),
    };
    // A new write core holds under the first one's ID once it went.
    const again: HeldAppCall = {
      ...live,
      request: JSON.stringify({ args: { title: "Invoice paid" } }),
      requestHash: "c".repeat(64),
    };
    const withOthers = await shown([], { apps: [live, tasks] });
    await press("Details: Update Notes");
    withOthers.holdApps([tasks]);
    await withOthers.changed();
    withOthers.holdApps([tasks, again]);
    await withOthers.changed();
    const reusedBeside = button("Details: Update Notes").getAttribute(
      "aria-expanded"
    );
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const alone = await shown([], { apps: [live] });
    await press("Details: Update Notes");
    alone.holdApps([tasks]);
    await alone.changed();
    alone.holdApps([again]);
    await alone.changed();

    expect({
      reusedBeside,
      reusedAlone: button("Details: Update Notes").getAttribute(
        "aria-expanded"
      ),
    }).toStrictEqual({ reusedBeside: "false", reusedAlone: "false" });
  });

  it("opens a workflow start with Details closed", async () => {
    await shown([], {
      starts: [
        {
          id: "start-held-1",
          workflow: "workflow-1",
          workflowName: "Month-end close",
          args: { month: "November" },
          argsHash: "a".repeat(64),
          chatId: "chat-1",
          requestedAt: "2026-11-15T10:00:00.000Z",
          expiresAt: tomorrow(),
        },
      ],
    });

    expect({
      start: {
        expanded: button(/^Details: Start Month-end close/u).getAttribute(
          "aria-expanded"
        ),
        exact: exactShown(),
      },
    }).toStrictEqual({
      start: { expanded: "false", exact: undefined },
    });
  });

  it("keep focus on Details as it opens them, and name on it the part it opened", async () => {
    await shown([], { apps: [{ ...note, expiresAt: tomorrow() }] });
    const details = button("Details: Update Notes");
    details.focus();
    await press("Details: Update Notes");
    const controls = details.getAttribute("aria-controls") ?? "";

    expect({
      focused: focused(),
      opened:
        document
          .querySelector(`#${CSS.escape(controls)}`)
          ?.contains(document.querySelector("pre")) ?? false,
    }).toStrictEqual({
      focused: "Details: Update Notes",
      opened: true,
    });
  });

  it("hold an email's Decline and Send a moment when it first comes, as a row's answers", async () => {
    const page = await shown([email], { later: true });
    page.begin();
    await later(pauseMs);
    await page.changed();
    await openCards();
    const arrived = emailAnswersUsable();
    await later(pauseMs);

    expect({ arrived, after: emailAnswersUsable() }).toStrictEqual({
      arrived: [false, false],
      after: [true, true],
    });
  });

  it("say why a write to an App waits: the chat read private information or what other people wrote", async () => {
    await shown([], { apps: [note] });

    expect({
      why: pageText().includes(
        "This chat read private information, a file or content from others. Check each value."
      ),
      sharing: pageText().includes("this could share it with others"),
    }).toStrictEqual({ why: true, sharing: false });
  });

  it("offers one review per draft and decides only the draft opened", async () => {
    const { decides } = await shown([issue, email]);
    const heads = visibleButtons();
    expect(
      heads.map((head) => [
        head.textContent,
        head.getAttribute("aria-expanded"),
      ])
    ).toStrictEqual([
      ["Send the invoice", "false"],
      ["To ben@acme.test · Invoice INV-7", "false"],
    ]);
    await press("To ben@acme.test · Invoice INV-7");
    expect(answersOf()).toStrictEqual([
      "Send: Send an email",
      "Cancel: Send an email",
    ]);
    await press("Send: Send an email");
    expect(decides).toStrictEqual([
      [{ id: email.id, decision: "approve", inputHash: email.inputHash }],
    ]);
  });

  it("flip a call as it is pressed, before core answers, and leave the others to answer", async () => {
    const { promise, resolve } = Promise.withResolvers<ChatHeldDecided[]>();
    await shown([issue, visit], { answer: async () => await promise });
    await openCards();
    await press("Create issue: Send the invoice");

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

  it("keep a press, and how core then takes it, when the thread draws the card elsewhere meanwhile", async () => {
    const { promise, resolve } = Promise.withResolvers<ChatHeldDecided[]>();
    const { move } = await shown([issue, visit], {
      answer: async () => await promise,
    });
    await openCards();
    await press("Create issue: Send the invoice");
    // A question sent meanwhile: the card moves from the answer to a row of its own.
    await move();
    const moved = document.querySelector("output")?.getAttribute("aria-label");
    resolve([{ id: issue.id, outcome: "refused", reason: "connect.too_late" }]);
    await settled();

    expect({
      moved,
      // Core's answer reaches the card where it is now.
      back: button(/^Create issue: Send the invoice/u).textContent,
    }).toStrictEqual({ moved: "Create issue: Approved", back: "Create issue" });
  });

  it("put a call connect refused back to waiting, with its reason in the page's words", async () => {
    await shown([issue], {
      answer: async () =>
        await Promise.resolve([
          { id: issue.id, outcome: "refused", reason: "permission.denied" },
        ]),
    });
    await openCards();
    await press("Create issue: Send the invoice");

    expect({
      reason: pageText().includes(
        "Grasp doesn't have access to do this, so nothing was done."
      ),
      approve: button("Create issue: Send the invoice").textContent,
    }).toStrictEqual({ reason: true, approve: "Create issue" });
  });

  it("show an Approve that was sent with no word of whether it took effect as of unknown outcome, saying it may or may not have been made, never as not done", async () => {
    const page = await shown([issue], {
      answer: async () =>
        await Promise.resolve([{ id: issue.id, outcome: "unknown" as const }]),
    });
    await openCards();
    await press("Create issue: Send the invoice");
    decidedIn(page.step, [issue]);
    page.end();
    await settled();

    expect({
      statuses: statuses(),
      said: pageText().includes(
        "This change may or may not have been made. Check before you ask for it again."
      ),
      notDone: pageText().includes("Not done"),
    }).toStrictEqual({
      statuses: ["Create issue: Outcome unknown"],
      said: true,
      notDone: false,
    });
  });

  it("keep a call pressed when core couldn't ask the chat after it, over a read from before, until what waits changes", async () => {
    const page = await shown([issue, visit], {
      unasked: true,
      answer: async () =>
        await Promise.resolve([{ id: issue.id, outcome: "decided" as const }]),
    });
    await openCards();
    await press("Create issue: Send the invoice");
    // A read that began before the decision: it still waits there.
    await page.again();
    const kept = { statuses: statuses(), answers: answersOf() };
    // What waits changes: core's word on it from then on.
    decidedIn(page.step, [issue]);
    await page.changed();
    const visitAnswers = [
      "Approve: Open a web page on example.com",
      "Cancel: Open a web page on example.com",
    ];

    expect({
      kept,
      changed: { statuses: statuses(), answers: answersOf() },
    }).toStrictEqual({
      kept: { statuses: ["Create issue: Approved"], answers: visitAnswers },
      changed: { statuses: [], answers: visitAnswers },
    });
  });

  it("take a decision made in one tab off its row there at once, and off the other tab's once core sends it", async () => {
    const { promise, resolve } = Promise.withResolvers<ChatHeldDecided[]>();
    const page = await shown([issue], {
      tabs: 2,
      answer: async () => await promise,
    });
    await openCards();
    await press("Create issue: Send the invoice");
    const pressed = [tab(1), tab(2)];
    decidedIn(page.step, [issue]);
    page.end();
    resolve([{ id: issue.id, outcome: "decided" }]);
    await settled();

    expect({ pressed, sent: [tab(1), tab(2)] }).toStrictEqual({
      pressed: [
        { answers: [], status: "Create issue: In progress" },
        {
          answers: ["Create issue: Send the invoice", "Cancel: Create issue"],
          status: undefined,
        },
      ],
      sent: [
        { answers: [], status: "Create issue: Created" },
        { answers: [], status: "Create issue: Decided" },
      ],
    });
  });

  it("show an App write core sends first in the update that ends the turn", async () => {
    const page = await shown([], { later: true });
    page.holdApps([{ ...note, expiresAt: tomorrow() }]);
    await page.endedWith();
    await later(pauseMs);

    expect(answersOf()).toStrictEqual([
      "Apply: Update Notes",
      "Cancel: Update Notes",
    ]);
  });

  it("show a workflow start the agent asked for on a card, with what it starts with, and start it with exactly that, or decline it", async () => {
    const start: HeldStart = {
      id: "start-held-1",
      workflow: "workflow-1",
      workflowName: "Month-end close",
      args: { month: "November" },
      argsHash: "a".repeat(64),
      chatId: "chat-1",
      requestedAt: "2026-11-15T10:00:00.000Z",
      expiresAt: tomorrow(),
    };
    const other = { ...start, id: "start-held-2", argsHash: "b".repeat(64) };
    const page = await shown([], { starts: [start, other] });
    await openCards();
    const before = {
      answers: answersOf(),
      where: marks(),
      what: pageText().includes("November"),
    };
    await press("Approve: Start Month-end close?, 1 of 2");
    await press("Cancel: Start Month-end close?, 2 of 2");

    expect({ before, started: page.started, after: answersOf() }).toStrictEqual(
      {
        before: {
          answers: [
            "Approve: Start Month-end close?, 1 of 2",
            "Cancel: Start Month-end close?, 1 of 2",
            "Approve: Start Month-end close?, 2 of 2",
            "Cancel: Start Month-end close?, 2 of 2",
          ],
          where: ["Month-end close", "Month-end close"],
          what: true,
        },
        started: [`start-held-1 ${"a".repeat(64)}`, "declined start-held-2"],
        after: [],
      }
    );
  });

  it("hold every answer a moment when only the line of how many more App writes wait goes, as the writes under it move up", async () => {
    const writes = [{ ...note, expiresAt: tomorrow() }];
    const page = await shown([], { apps: writes, moreApps: 1 });
    // The last one beyond the card was decided elsewhere.
    page.holdApps(writes, 0);
    await page.changed();

    expect({
      line: pageText().includes("and 1 more"),
      usable: approves().map(({ usable }) => usable),
    }).toStrictEqual({ line: false, usable: [false] });
  });

  it("name a start core sends again by what its workflow is called now", async () => {
    const start: HeldStart = {
      id: "start-held-1",
      workflow: "workflow-1",
      workflowName: "Month-end close",
      args: { month: "November" },
      argsHash: "a".repeat(64),
      chatId: "chat-1",
      requestedAt: "2026-11-15T10:00:00.000Z",
      expiresAt: tomorrow(),
    };
    const page = await shown([], { starts: [start] });
    await openCards();
    const before = answersOf();
    page.holdStarts([{ ...start, workflowName: "Quarter close" }]);
    await page.changed();

    expect({ before, after: answersOf() }).toStrictEqual({
      before: [
        "Approve: Start Month-end close?",
        "Cancel: Start Month-end close?",
      ],
      after: ["Approve: Start Quarter close?", "Cancel: Start Quarter close?"],
    });
  });

  it("say in one plain line how many more App writes wait than core sent", async () => {
    await shown([], { apps: [note], moreApps: 3 });

    expect(pageText()).toContain("and 3 more");
  });

  it("read nothing of its own: it shows what core sends, and never reads again on a timer", async () => {
    const { asked } = await shown([issue], { apps: [note] });
    await openCards();
    await later(60_000);

    expect({ asked, shown: answersOf() }).toStrictEqual({
      asked: [],
      shown: [
        "Create issue: Send the invoice",
        "Cancel: Create issue",
        "Apply: Update Notes",
        "Cancel: Update Notes",
      ],
    });
  });

  it("name two calls of one sentence by their place", async () => {
    await shown([
      issue,
      action({ id: "pending-8", inputHash: "a".repeat(64) }),
    ]);
    await openCards();
    const names = visibleButtons()
      .map((each) => each.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("Create issue:"));

    expect(names).toStrictEqual([
      "Create issue: Send the invoice, 1 of 2",
      "Create issue: Send the invoice, 2 of 2",
    ]);
  });

  it("keep focus on how a pressed call stands while connect sends it", async () => {
    const { promise, resolve } = Promise.withResolvers<ChatHeldDecided[]>();
    await shown([issue], { answer: async () => await promise });
    await openCards();
    button("Create issue: Send the invoice").focus();
    await press("Create issue: Send the invoice");
    const onStatus = document.activeElement?.getAttribute("aria-label");
    resolve([{ id: issue.id, outcome: "decided" }]);
    await settled();

    expect(onStatus).toBe("Create issue: In progress");
  });

  it("put every call of a decision that failed back to waiting, with why", async () => {
    await shown([issue, visit], {
      answer: async () => {
        await Promise.resolve();
        throw new Error("Grasp can't be reached right now.");
      },
    });
    await openCards();
    await press("Create issue: Send the invoice");
    await press(/^Approve: Open a web page/u);

    expect({
      reasons: pageText().split("Grasp can't be reached right now.").length - 1,
      usable: approves().length,
    }).toStrictEqual({ reasons: 2, usable: 2 });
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
    await press("Apply: Update Notes");
    await openCards();
    await press("Create issue: Send the invoice");
    await page.changed();
    await page.run(false);

    const turnOver = {
      reasons: reasonsShown(),
      answers: answersOf(),
      where: [...document.querySelectorAll("[role=img]")].map((each) =>
        each.getAttribute("aria-label")
      ),
      carriedOn: [...page.carriedOn],
    };
    // Nothing of the step's call can be answered: only dismissed.
    await press("Dismiss");
    const dismissed = reasonsShown();
    await page.run(true);
    await page.run(false);

    expect({ turnOver, dismissed, nextTurnOver: reasonsShown() }).toStrictEqual(
      {
        turnOver: {
          reasons: [true, true],
          answers: [],
          // Neither listed any more: the App's name goes with the rest of
          // what it held, the connection is the chat's.
          where: ["Linear", "an app"],
          carriedOn: [],
        },
        dismissed: [true, false],
        nextTurnOver: [false, false],
      }
    );
  });

  it("tell the chat to go on once an App write's confirmation went through, and not for a visit of the step, which connect answers", async () => {
    const { carriedOn } = await shown([visit], { apps: [note] });
    await press("Approve: Open a web page on example.com");
    const afterVisit = [...carriedOn];
    await press("Apply: Update Notes");

    expect({ afterVisit, carriedOn }).toStrictEqual({
      afterVisit: [],
      carriedOn: ["chat-1"],
    });
  });

  it("keep a declined call as one line that says so", async () => {
    await shown([issue]);
    await openCards();
    await press("Cancel: Create issue");

    expect({
      status: document.querySelector("output")?.getAttribute("aria-label"),
      answers: [...document.querySelectorAll("button")].some((each) =>
        (each.getAttribute("aria-label") ?? "").startsWith("Approve:")
      ),
    }).toStrictEqual({
      status: "Create issue: Cancelled",
      answers: false,
    });
  });

  it("show a call connect had decided as decided, whatever was pressed: Decline, as the Inbox sent it", async () => {
    const page = await shown([issue], {
      answer: async (decisions) => {
        await Promise.resolve();
        decidedIn(page.step, decisions);
        page.end();
        return decisions.map(({ id }) => ({ id, outcome: "duplicate" }));
      },
    });
    await openCards();
    await press("Cancel: Create issue");
    await page.changed();

    expect(statuses()).toStrictEqual(["Create issue: Decided"]);
  });

  it.each([
    ["sending", "In progress"],
    ["done", "Approved"],
    ["declined", "Cancelled"],
    ["expired", "Expired"],
    ["failed", "Not done"],
    ["unknown", "Outcome unknown"],
    ["resolved", "Decided"],
  ] as const)(
    "draw a call connect's record says is %s as that, nothing pressed here, as a page opened or reloaded then does: named as the record names it, nothing to decide",
    async (state, words) => {
      await shown([issue], { states: { [issue.id]: state } });

      // Connect no longer lists it as waiting: what it held isn't shown,
      // but what it was and where it acts are, from connect's record.
      expect({
        statuses: statuses(),
        marks: marks(),
        answers: answersOf(),
      }).toStrictEqual({
        statuses: [`Create issue: ${words}`],
        marks: ["Linear"],
        answers: [],
      });
    }
  );

  it.each([
    ["failed", "This action didn't work."],
    [
      "unknown",
      "This change may or may not have been made. Check before you ask for it again.",
    ],
  ] as const)(
    "say why a call connect's record says is %s, nothing pressed here, as a page opened or reloaded then does, by its own title",
    async (state, said) => {
      const page = await shown([email], { states: { [email.id]: state } });
      const before = pageText().includes(said);
      await press("Dismiss");
      // Read again, it stays dismissed here.
      page.stand(email.id, state);
      await page.changed();

      expect({
        statuses: statuses(),
        before,
        dismissed: pageText().includes(said),
      }).toStrictEqual({
        statuses: [
          `Send an email: ${state === "failed" ? "Not done" : "Outcome unknown"}`,
        ],
        before: true,
        dismissed: false,
      });
    }
  );

  it.each([
    ["Send", "done", "Sent", undefined],
    ["Cancel", "declined", "Cancelled", undefined],
    ["Send", "failed", "Not done", "This action didn't work."],
    [
      "Send",
      "unknown",
      "Outcome unknown",
      "This change may or may not have been made. Check before you ask for it again.",
    ],
  ] as const)(
    "say what became of a call pressed %s here as connect's record says it is %s, its reason with it, for as long as the card shows: as the same run answers, once it ended, and in the next turn after the step went on",
    async (choice, state, words, reason) => {
      // Core keeps the step among what waits, as connect decided it, until
      // the person's next question (chat/assistant/conversation.ts
      // `decidedKey`).
      const page = await shown([email], {
        running: false,
        answer: async (decisions) => {
          await Promise.resolve();
          page.stand(email.id, state);
          return decisions.map(({ id }) => ({ id, outcome: "decided" }));
        },
      });
      await openCards();
      await press(`${choice}: Send an email`);
      const seen = () => ({
        statuses: statuses(),
        reason: reason !== undefined && pageText().includes(reason),
      });
      const parked = seen();
      // The same run goes on, and ends.
      await page.run(true);
      const answering = seen();
      await page.run(false);
      const answered = seen();
      // The person's next question: the step goes on.
      page.end();
      await page.run(true);
      await page.changed();
      const next = seen();

      const shows = {
        statuses: [`Send an email: ${words}`],
        reason: reason !== undefined,
      };
      expect({ parked, answering, answered, next }).toStrictEqual({
        parked: shows,
        answering: shows,
        answered: shows,
        next: shows,
      });
    }
  );

  it("draw a call connect's record says waits with its answers, nothing pressed here", async () => {
    await shown([issue], { states: { [issue.id]: "waiting" } });
    await openCards();

    expect({ statuses: statuses(), answers: answersOf() }).toStrictEqual({
      statuses: [],
      answers: ["Create issue: Send the invoice", "Cancel: Create issue"],
    });
  });

  it("show the other tab a call approved in one as in progress while connect sends it, with nothing to decide", async () => {
    const { promise, resolve } = Promise.withResolvers<ChatHeldDecided[]>();
    const page = await shown([issue], {
      tabs: 2,
      answer: async () => await promise,
    });
    await openCards();
    await press("Create issue: Send the invoice");
    // Connect took it and sends it: what waits changed, read afresh.
    page.stand(issue.id, "sending");
    await page.changed();
    const sending = [tab(1), tab(2)];
    resolve([{ id: issue.id, outcome: "decided" }]);
    await settled();

    expect(sending).toStrictEqual([
      { answers: [], status: "Create issue: In progress" },
      { answers: [], status: "Create issue: In progress" },
    ]);
  });

  it("show a call no longer waiting, nothing pressed here, as decided: by a stop, a message, or elsewhere", async () => {
    const page = await shown([issue]);
    page.end();
    await page.changed();

    expect(statuses()).toStrictEqual(["Create issue: Decided"]);
  });

  it("leave focus in the box being typed in when a call comes back to waiting, is decided elsewhere, or its card changes shape", async () => {
    const { promise, resolve } = Promise.withResolvers<ChatHeldDecided[]>();
    const { step, changed } = await shown([issue, visit], {
      answer: async () => await promise,
    });
    await openCards();
    await press("Create issue: Send the invoice");
    document.querySelector("input")?.focus();
    // Refused: the call waits again, its answers back.
    resolve([
      { id: issue.id, outcome: "refused", reason: "permission.denied" },
    ]);
    await changed();
    const refused = {
      focus: focused(),
      back: button("Create issue: Send the invoice").textContent,
    };
    // Decided in another tab.
    decidedIn(step, [visit]);
    await changed();
    const elsewhere = focused();
    // The step goes on to one of a single call: the card changes shape.
    step.step = "call-2";
    step.calls = [{ id: visit.id, state: "waiting" }];
    await changed();

    expect({ refused, elsewhere, reshaped: focused() }).toStrictEqual({
      refused: { focus: "Ask Grasp", back: "Create issue" },
      elsewhere: "Ask Grasp",
      reshaped: "Ask Grasp",
    });
  });

  it("take a call connect refused as pressed again at once, its reason gone and nothing left to press until core answers, then back with the reason once connect refuses it again", async () => {
    let refusing = Promise.withResolvers<ChatHeldDecided[]>();
    const { decides } = await shown([issue, visit], {
      answer: async () => await refusing.promise,
    });
    const reason = "Grasp doesn't have access to do this, so nothing was done.";
    await openCards();
    await press("Create issue: Send the invoice");
    refusing.resolve([
      { id: issue.id, outcome: "refused", reason: "permission.denied" },
    ]);
    await settled();
    await later(pauseMs);
    const before = {
      reason: pageText().includes(reason),
      approve: approves().find(
        ({ name }) => name === "Create issue: Send the invoice"
      )?.usable,
    };
    refusing = Promise.withResolvers<ChatHeldDecided[]>();
    await openCards();
    await press("Create issue: Send the invoice");
    const pressed = {
      status: document.querySelector("output")?.getAttribute("aria-label"),
      reason: pageText().includes(reason),
      answers: answersOf().filter((name) => name.endsWith("Create issue")),
    };
    refusing.resolve([
      { id: issue.id, outcome: "refused", reason: "permission.denied" },
    ]);
    await settled();
    await later(pauseMs);

    expect({
      before,
      pressed,
      decides: decides.length,
      after: {
        reason: pageText().includes(reason),
        approve: approves().find(
          ({ name }) => name === "Create issue: Send the invoice"
        )?.usable,
      },
    }).toStrictEqual({
      before: { reason: true, approve: true },
      pressed: {
        status: "Create issue: Approved",
        reason: false,
        answers: [],
      },
      decides: 2,
      after: { reason: true, approve: true },
    });
  });

  it("hold every answer a moment once a press changes the card, so the second press of a double click sends nothing, and let them be pressed after", async () => {
    const { decides } = await shown([issue, visit]);
    await openCards();
    await press("Create issue: Send the invoice");
    const next = /^Approve: Open a web page/u;
    const held = approves().find(({ name }) =>
      name.startsWith("Approve: Open a web page")
    )?.usable;
    await pressAtOnce(next);
    const sent = decides.length;
    await press(next);

    expect({ held, sent, after: decides.length }).toStrictEqual({
      held: false,
      sent: 1,
      after: 2,
    });
  });

  it("drop an App write a read no longer lists, its App's name and request with it, while another waits", async () => {
    const notes = { ...note, expiresAt: tomorrow() };
    const tasks: HeldAppCall = {
      ...notes,
      id: "held-2",
      appId: "app-2",
      appName: "Tasks",
      request: JSON.stringify({ args: { title: "Chase Kestrel" } }),
    };
    const { holdApps, changed } = await shown([], { apps: [notes, tasks] });
    const before = [
      marks().includes("Notes"),
      pageText().includes("Invoice sent"),
    ];
    // An erasure withdrew it.
    holdApps([tasks]);
    await changed();

    expect({
      before,
      after: [marks().includes("Notes"), pageText().includes("Invoice sent")],
      waits: answersOf(),
    }).toStrictEqual({
      before: [true, true],
      after: [false, false],
      waits: ["Apply: Update Tasks", "Cancel: Update Tasks"],
    });
  });

  it("show nothing of the App writes while core couldn't read them, only that they can't be shown, and show them once core sends them again", async () => {
    const { refuse, changed } = await shown([], {
      apps: [{ ...note, expiresAt: tomorrow() }],
    });
    const before = contentShown();
    refuse("apps", "This chat can't be checked against an erasure right now.");
    await changed();
    const refused = {
      content: contentShown(),
      neutral: neutral(),
      answers: answersOf(),
      // Core reads them again by itself: nothing to press.
      buttons: [...document.querySelectorAll("button")].length,
    };
    // Read again by core, a while later.
    refuse("apps");
    await changed();

    expect({
      before,
      refused,
      after: { content: contentShown(), neutral: neutral() },
    }).toStrictEqual({
      before: [true, true],
      refused: {
        content: [false, false],
        neutral: true,
        answers: [],
        buttons: 0,
      },
      after: { content: [true, true], neutral: false },
    });
  });

  it("drop a step's call that connect no longer returns, saying it can only be declined", async () => {
    const { hold, changed } = await shown([issue]);
    const before = pageText().includes("Send the invoice");
    hold([]);
    await changed();

    expect({
      before,
      after: pageText().includes("Send the invoice"),
      withheld: pageText().includes(
        "Its details are withheld, so you can only cancel this request."
      ),
      details: [...document.querySelectorAll("button")].some((each) =>
        (each.getAttribute("aria-label") ?? "").startsWith("Details")
      ),
      approves: approves().map(({ usable }) => usable),
    }).toStrictEqual({
      before: true,
      after: false,
      withheld: true,
      details: false,
      approves: [false],
    });
  });

  it("show nothing of a step's calls while core couldn't read them from connect, say they can't be shown now, and show them again once core sends them", async () => {
    const { refuse, changed, decides } = await shown([email]);
    const content = (): boolean =>
      ["ben@acme.test", "Invoice INV-7"].some((words) =>
        pageText().includes(words)
      );
    const before = content();
    refuse("actions", "Grasp can't be reached right now.");
    await changed();
    const refused = {
      content: content(),
      unshown: pageText().includes(
        "Its details can't be shown right now, so you can only cancel this request."
      ),
      answers: answersOf(),
      approves: approves().map(({ usable }) => usable),
    };
    refuse("actions");
    await changed();
    const after = content();
    await openCards();
    await press("Send: Send an email");

    expect({ before, refused, after, decides }).toStrictEqual({
      before: true,
      refused: {
        content: false,
        unshown: true,
        answers: ["Send: Send an email", "Cancel: Send an email"],
        approves: [false],
      },
      after: true,
      decides: [
        [{ id: email.id, decision: "approve", inputHash: email.inputHash }],
      ],
    });
  });

  it("show a call connect let lapse as expired, nothing of what it held, while the step hasn't gone on", async () => {
    const lapsing = { ...issue, endsAt: "2026-11-15T23:00:00.000Z" };
    const { hold, changed } = await shown([lapsing]);
    hold([]);
    await changed();

    expect({
      status: document.querySelector("output")?.getAttribute("aria-label"),
      input: pageText().includes("Send the invoice"),
      answers: answersOf(),
    }).toStrictEqual({
      status: "Create issue: Expired",
      input: false,
      answers: [],
    });
  });

  it("keep why a decision didn't go through on its call when the next step takes the card's place, on every read of it, until it is dismissed", async () => {
    const page = await shown([issue], {
      answer: async () => {
        await Promise.resolve();
        throw new Error("This step has ended.");
      },
    });
    await openCards();
    await press("Create issue: Send the invoice");
    page.step.step = "call-2";
    page.step.calls = [{ id: visit.id, state: "waiting" }];
    page.hold([visit]);
    await page.changed();
    // The new step read again, twice.
    await page.changed();
    await page.changed();
    const kept = {
      reason: pageText().split("This step has ended.").length - 1,
      statuses: statuses(),
      input: pageText().includes("Send the invoice"),
      answers: answersOf(),
    };
    await press("Dismiss");

    expect({
      kept,
      dismissed: {
        reason: pageText().includes("This step has ended."),
        statuses: statuses(),
      },
    }).toStrictEqual({
      kept: {
        reason: 1,
        statuses: ["Create issue: Not done"],
        input: false,
        answers: [
          "Approve: Open a web page on example.com",
          "Cancel: Open a web page on example.com",
        ],
      },
      dismissed: { reason: false, statuses: [] },
    });
  });

  it("hold every answer a moment when the card first comes, however long after the chat's other answers were read", async () => {
    const page = await shown([issue], { later: true });
    page.begin();
    // The chat's other answers were read, and their pause is over, before
    // core sends the step.
    await later(pauseMs);
    await page.changed();
    await openCards();
    const arrived = approves().map(({ usable }) => usable);
    await later(pauseMs);

    expect({
      arrived,
      after: approves().map(({ usable }) => usable),
    }).toStrictEqual({
      arrived: [false],
      after: [true],
    });
  });

  it("hold a reason's Dismiss a moment too when the card changes, so a press meant for the row above drops no reason unseen", async () => {
    const tasks: HeldAppCall = {
      ...note,
      id: "held-2",
      appName: "Tasks",
      expiresAt: tomorrow(),
    };
    const failed = "The App couldn't make that change.";
    await shown([], {
      apps: [tasks, { ...note, expiresAt: tomorrow() }],
      appFailure: failed,
    });
    await press("Apply: Update Notes");
    await press("Apply: Update Tasks");
    const dismiss = button("Dismiss");
    const held =
      dismiss.getAttribute("aria-disabled") ?? String(dismiss.disabled);
    await pressAtOnce("Dismiss");
    const kept = pageText().split(failed).length - 1;
    await press("Dismiss");

    expect({
      held,
      kept,
      after: pageText().split(failed).length - 1,
    }).toStrictEqual({
      held: "true",
      kept: 2,
      after: 1,
    });
  });

  it("keep a call whose decision core hasn't answered when the turn ends, and the reason core's answer brings", async () => {
    const { promise, resolve } = Promise.withResolvers<ChatHeldDecided[]>();
    const page = await shown([issue], { answer: async () => await promise });
    await openCards();
    await press("Create issue: Send the invoice");
    page.end();
    await page.changed();
    await page.run(false);
    const meanwhile = document
      .querySelector("output")
      ?.getAttribute("aria-label");
    resolve([
      { id: issue.id, outcome: "refused", reason: "This step has ended." },
    ]);
    await settled();

    expect({
      meanwhile,
      reason: pageText().includes("This step has ended."),
    }).toStrictEqual({ meanwhile: "Create issue: Created", reason: true });
  });

  it("keep an App write whose decline core hasn't answered when the turn ends, and why it didn't go through", async () => {
    const { promise, reject } = Promise.withResolvers<undefined>();
    const page = await shown([], {
      apps: [{ ...note, expiresAt: tomorrow() }],
      appDecline: async () => {
        await promise;
      },
    });
    await press("Cancel: Update Notes");
    page.holdApps([]);
    page.end();
    await page.changed();
    await page.run(false);
    const meanwhile = document
      .querySelector("output")
      ?.getAttribute("aria-label");
    reject(new Error("Grasp can't be reached right now."));
    await settled();

    expect({
      meanwhile,
      reason: pageText().includes("Grasp can't be reached right now."),
    }).toStrictEqual({
      meanwhile: "Update Notes: Cancelled",
      reason: true,
    });
  });

  it("open a lone call's Details closed, whatever the one before it had open", async () => {
    const page = await shown([update]);
    await openCards();
    await press("Details: Update issue, 2 more");
    const before = exactShown() !== undefined;
    const next = action({
      ...update,
      id: "pending-8",
      inputHash: "a".repeat(64),
    });
    page.step.step = "call-2";
    page.step.calls = [{ id: next.id, state: "waiting" }];
    page.hold([next]);
    await page.changed();

    expect({ before, after: exactShown() }).toStrictEqual({
      before: true,
      after: undefined,
    });
  });

  it("make the exact input a stop for the keyboard, named, once it is taller than its bound", async () => {
    // happy-dom lays nothing out: the block's sizes, and the size watch
    // that reads them as the browser's first does, are given here.
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      function scrollHeight(this: HTMLElement) {
        return this.tagName === "PRE" ? 900 : 0;
      }
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      function clientHeight(this: HTMLElement) {
        return this.tagName === "PRE" ? 240 : 0;
      }
    );
    vi.stubGlobal(
      "ResizeObserver",
      class implements ResizeObserver {
        readonly #heard: ResizeObserverCallback;
        #watching = false;
        constructor(heard: ResizeObserverCallback) {
          this.#heard = heard;
        }
        observe() {
          this.#watching = true;
          queueMicrotask(() => {
            if (this.#watching) {
              this.#heard([], this);
            }
          });
        }
        unobserve() {
          this.#watching = false;
        }
        disconnect() {
          this.#watching = false;
        }
      }
    );
    await shown([update]);
    await openCards();
    await press("Details: Update issue, 2 more");
    const block = document.querySelector("pre");

    expect({
      focusable: block?.tabIndex,
      role: block?.getAttribute("role"),
      name: block?.getAttribute("aria-label"),
    }).toStrictEqual({
      focusable: 0,
      role: "region",
      name: "Exactly what Grasp sends",
    });
  });
});
