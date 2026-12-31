// @vitest-environment happy-dom
import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatAsked } from "@grasp-os/shared/chat-asks";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { AskOrCompose, answersText, pendingAsk } from "./asked-questions.tsx";
import type { AskAnswer } from "./asked-questions.tsx";

// What the chat's agent asks, in place of the box: one question at a time,
// an option or the person's own words for each, keys to pick and go on,
// and Send only once every question has an answer. Picking sends nothing:
// only Send does, and what it sends is the answers as plain text, with
// what was picked beside it for a page that asked itself.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Load the lazy form controls before the first render, outside the test timeout.
await import("./asked-questions-card.tsx");

const asked: ChatAsked = {
  callId: "call-1",
  questions: [
    {
      kind: "choice",
      header: "Rhythm",
      question: "How often?",
      options: [
        { label: "Daily", description: "Every working day" },
        { label: "Weekly", description: "On Mondays" },
      ],
      recommended: 1,
    },
    {
      kind: "choice",
      question: "To whom?",
      options: [{ label: "Me" }, { label: "My team" }, { label: "Finance" }],
      multiple: true,
    },
  ],
};

let root: Root | undefined;

const unmount = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

/**
 * The box's place, waiting on `asked`, in the app's frame, with the model
 * `model` to answer; records what it sent, which core takes while
 * `core.takes`, and keeps a control of its own.
 */
const placed = async (model = "openai/gpt-5", questions = asked) => {
  const sent: { text: string; given: readonly AskAnswer[] }[] = [];
  const core = { takes: true };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <AskOrCompose
          asking={questions}
          busy={false}
          model={model}
          models={model === "" ? [] : [model]}
          onAnswer={async (text, given) => {
            sent.push({ text, given });
            return await Promise.resolve(core.takes);
          }}
          onSend={() => {
            // Typed questions go elsewhere.
          }}
          onText={() => {
            // Typed elsewhere.
          }}
          subject={{
            scoped: true,
            icon: false,
            line: <span>About Invoices</span>,
            more: undefined,
          }}
          text=""
        >
          <button type="button">Open the chat</button>
        </AskOrCompose>
      ),
    }),
    history: createMemoryHistory(),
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
  return { sent, core };
};

/**
 * The box's place, waiting on `asked`, with `text` in the box and `offered`
 * above it, and a button of the page's that asks in the chat (`reveal`).
 */
const placedUnderAsk = async (text: string, offered: string | undefined) => {
  const Place = () => {
    const [asks, setAsks] = useState(0);
    return (
      <>
        <button
          onClick={() => {
            setAsks(asks + 1);
          }}
          type="button"
        >
          Ask from the page
        </button>
        <AskOrCompose
          asking={asked}
          busy={false}
          model="openai/gpt-5"
          models={["openai/gpt-5"]}
          {...(offered === undefined
            ? {}
            : {
                offer: {
                  text: `What is this about? “${offered}”`,
                  label: offered,
                  onAdd: () => {
                    // Added elsewhere.
                  },
                  onDismiss: () => {
                    // Let go elsewhere.
                  },
                },
              })}
          onAnswer={async () => await Promise.resolve(true)}
          onSend={() => {
            // Typed questions go elsewhere.
          }}
          onText={() => {
            // Typed elsewhere.
          }}
          reveal={asks}
          text={text}
        />
      </>
    );
  };
  const router = createRouter({
    routeTree: createRootRoute({ component: Place }),
    history: createMemoryHistory(),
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
};

/** Lets the questions settle: what they scheduled, focus moved a frame on. */
const settle = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 20);
    await promise;
  });
};

const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) =>
      (each.textContent.trim() === name ||
        each.getAttribute("aria-label") === name) &&
      each.closest("[hidden]") === null
  );
  if (found === undefined) {
    throw new Error(`No button ${name}`);
  }
  return found;
};

/** The element whose ID is `id`. */
const byId = (id: string): Element | null =>
  document.querySelector(`[id="${id}"]`);

/** The choice named `label`: its radio, or its checkbox where several are taken. */
const choice = (label: string): HTMLElement => {
  const found = [
    ...document.querySelectorAll<HTMLElement>(
      '[role="radio"], [role="checkbox"]'
    ),
  ].find(
    (each) =>
      byId((each.getAttribute("aria-labelledby") ?? "").split(" ")[0] ?? "")
        ?.textContent === label
  );
  if (found === undefined) {
    throw new Error(`No choice ${label}`);
  }
  return found;
};

const click = async (element: HTMLElement): Promise<void> => {
  act(() => {
    element.click();
  });
  await settle();
};

/** Picks the choice named `label`, as the person does. */
const pick = async (label: string): Promise<void> => {
  await click(choice(label));
};

/** Whether the choice named `label` is picked. */
const picked = (label: string): boolean =>
  choice(label).getAttribute("aria-checked") === "true";

/** Presses `key` where focus is, as the person does, with no click first. */
const press = async (key: string): Promise<void> => {
  const focused = document.activeElement ?? document.body;
  act(() => {
    focused.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    );
  });
  await settle();
};

/** How often the place says what its chat is about, and whether its box shows. */
const scopeShown = () => ({
  times: document.body.textContent.split("About Invoices").length - 1,
  box: document.querySelector('[role="textbox"]') !== null,
});

/** Types `text` into the field for the person's own words. */
const typeOwn = async (text: string): Promise<void> => {
  const field = [
    ...document.querySelectorAll<HTMLInputElement>('input[aria-label="Other"]'),
  ].find((each) => each.closest("[hidden]") === null);
  if (field === undefined) {
    throw new Error("No field for their own words");
  }
  act(() => {
    field.focus();
    const prototype = Reflect.getPrototypeOf(field) ?? {};
    Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      field,
      text
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};

const says = (text: string): boolean =>
  document.body.textContent.includes(text);

/** Whether the box to ask in shows. */
const typing = (): boolean =>
  document.querySelector('[role="textbox"]') !== null;

const fill = async (selector: string, value: string) => {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    selector
  );
  if (!field) {
    throw new Error(`Missing field ${selector}`);
  }
  act(() => {
    field.focus();
    Reflect.getOwnPropertyDescriptor(
      Reflect.getPrototypeOf(field) ?? {},
      "value"
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.blur();
  });
  await settle();
};
const control = (selector: string) => {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) {
    throw new Error(`Missing ${selector} in ${document.body.textContent}`);
  }
  return element;
};
describe("questions in place of the box", () => {
  afterEach(unmount);

  it("submits a structured answer entered after returning to a skipped item", async () => {
    const { sent } = await placed(undefined, {
      callId: "edited",
      questions: [
        { kind: "text", id: "a", label: "Name" },
        { kind: "boolean", id: "b", label: "Invite" },
      ],
    });
    await click(button("Skip"));
    await click(button("Previous"));
    await fill('input[aria-label="Name"]', "Team");
    await click(button("Next"));
    await click(button("Send answer"));
    expect(sent.map((answer) => answer.text)).toStrictEqual([
      "1. Name — Team\n2. Invite — No",
    ]);
  });

  it("sends typed fields and a switch together as the next message", async () => {
    const { sent } = await placed(undefined, {
      callId: "fields",
      questions: [
        {
          kind: "text",
          id: "a",
          label: "Name",
          multiline: true,
          required: true,
          placeholder: "Enter name",
        },
        {
          kind: "number",
          id: "b",
          label: "Seats",
          min: 0,
          max: 10,
          step: 2,
          required: true,
        },
        {
          kind: "select",
          id: "c",
          label: "Region",
          options: [
            { label: "Europe", value: "eu" },
            { label: "Asia", value: "as" },
          ],
          required: true,
        },
        { kind: "boolean", id: "d", label: "Invite", defaultValue: false },
      ],
    });
    await fill('textarea[placeholder="Enter name"]', "Team");
    await click(button("Next"));
    await fill('input[aria-label="Seats"]', "4");
    await click(button("Next"));
    await click(control('[role="combobox"]'));
    await click(control('[role="option"]'));
    await click(button("Next"));
    await click(control('[role="switch"]'));
    await click(button("Send answer"));
    expect(sent.map((answer) => answer.text)).toStrictEqual([
      "1. Name — Team\n2. Seats — 4\n3. Region — Europe\n4. Invite — Yes",
    ]);
  });

  it("goes one question at a time, sends nothing on a pick, and sends each answer after its question once the last has one", async () => {
    const { sent } = await placed();
    const shownFirst = {
      question: says("How often?"),
      progress:
        document.querySelector(
          '[role="progressbar"][aria-valuenow="1"][aria-valuemax="2"]'
        ) !== null,
      recommended: (choice("Weekly").getAttribute("aria-labelledby") ?? "")
        .split(" ")
        .map((id) => document.querySelector(`#${id}`)?.textContent)
        .includes("Recommended"),
      described: says("On Mondays"),
      next: button("Next").disabled,
    };
    await pick("Weekly");
    const nextOnceAnswered = button("Next").disabled;
    await click(button("Next"));
    await pick("Me");
    await pick("Finance");
    const sentBeforeSend = sent.length;
    await click(button("Send answer"));

    expect({
      shownFirst,
      nextOnceAnswered,
      sentBeforeSend,
      sent,
    }).toStrictEqual({
      shownFirst: {
        question: true,
        progress: true,
        recommended: true,
        described: true,
        next: true,
      },
      nextOnceAnswered: false,
      sentBeforeSend: 0,
      sent: [
        {
          // Each answer after the question it answers, so the message
          // reads right wherever it is read again.
          text: "1. How often? — Weekly\n2. To whom? — Me and Finance",
          given: [{ picked: [1] }, { picked: [0, 2] }],
        },
      ],
    });
  });

  it("says what the chat is about over the questions too, and once alone over the box", async () => {
    await placed();
    const overQuestions = scopeShown();
    await settle();
    act(() => {
      button("Type instead").click();
    });
    await settle();

    expect({ overQuestions, overBox: scopeShown() }).toStrictEqual({
      overQuestions: { times: 1, box: false },
      overBox: { times: 1, box: true },
    });
  });

  it("picks by number, goes on and sends with Enter, and types instead with Esc", async () => {
    const { sent } = await placed();
    choice("Daily").focus();
    await press("2");
    const second = picked("Weekly");
    await press("1");
    const first = picked("Daily");
    await press("Enter");
    choice("Me").focus();
    await press("2");
    await press("3");
    await press("2");
    const toWhom = ["Me", "My team", "Finance"].map(picked);
    await press("Enter");
    const answered = [...sent];
    unmount();
    await placed();
    choice("Daily").focus();
    await press("Escape");

    expect({
      second,
      first,
      toWhom,
      answered: answered.map(({ text }) => text),
      typing: typing(),
      inBox: document.activeElement?.getAttribute("role"),
    }).toStrictEqual({
      second: true,
      first: true,
      // 2 picked My team, 3 Finance, and 2 again took My team off.
      toWhom: [false, false, true],
      answered: ["1. How often? — Daily\n2. To whom? — Finance"],
      typing: true,
      inBox: "textbox",
    });
  });

  it("gives the cursor to the next question once that shows, however soon a frame comes", async () => {
    await placed();
    choice("Daily").focus();
    const taken: { question: string; shows: boolean }[] = [];
    const hears = ({ target }: Event) => {
      if (target instanceof HTMLFieldSetElement) {
        taken.push({
          question: target.querySelector("p")?.textContent ?? "",
          shows: target.closest("[hidden]") === null,
        });
      }
    };
    document.addEventListener("focusin", hears);
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ],
    });
    act(() => {
      choice("Daily").dispatchEvent(
        new KeyboardEvent("keydown", { key: "1", bubbles: true })
      );
    });
    // The next question's turn and some frames, all before React draws it.
    act(() => {
      vi.advanceTimersByTime(400);
    });
    vi.useRealTimers();
    document.removeEventListener("focusin", hears);

    expect(taken).toStrictEqual([{ question: "To whom?", shows: true }]);
  });

  it("takes the person's own words, alone or beside what they picked", async () => {
    const { sent } = await placed();
    await typeOwn(" Every other week ");
    await click(button("Next"));
    await pick("Me");
    await typeOwn("the auditors");
    await click(button("Send answer"));

    expect(sent).toStrictEqual([
      {
        text: "1. How often? — Every other week\n2. To whom? — Me and the auditors",
        given: [
          { picked: [], own: "Every other week" },
          { picked: [0], own: "the auditors" },
        ],
      },
    ]);
  });

  it("keeps the person's answers and question when they type instead and come back, beside the place's own controls", async () => {
    await placed();
    await pick("Weekly");
    await click(button("Next"));
    const own = button("Open the chat").type;
    await click(button("Type instead"));
    const boxShown = typing();
    const inBox = document.activeElement?.getAttribute("role");
    await click(button("Back to the 2 questions"));
    const onSecond = says("To whom?") && !typing();
    // On the question shown, its first answer.
    const inQuestion = document.activeElement === choice("Me");
    await click(button("Previous"));

    expect({
      own,
      boxShown,
      inBox,
      onSecond,
      inQuestion,
      kept: picked("Weekly"),
    }).toStrictEqual({
      own: "button",
      boxShown: true,
      inBox: "textbox",
      onSecond: true,
      inQuestion: true,
      kept: true,
    });
  });

  it("keeps the choices and actions when core refuses the answers, to send them again or type instead", async () => {
    const { sent, core } = await placed();
    core.takes = false;
    await pick("Weekly");
    await click(button("Next"));
    await pick("Me");
    await click(button("Send answer"));
    const refused = {
      kept: picked("Me"),
      send: button("Send answer").disabled,
      typeInstead: button("Type instead").disabled,
    };
    core.takes = true;
    await click(button("Send answer"));

    expect({
      refused,
      tries: sent.length,
      choicesOnceTaken: document.querySelectorAll('[role="checkbox"]').length,
    }).toStrictEqual({
      refused: { kept: true, send: false, typeInstead: false },
      tries: 2,
      choicesOnceTaken: 0,
    });
  });

  it.each([
    { draft: "", offered: undefined },
    { draft: "My own question", offered: "Invoices overdue" },
  ])(
    "shows the box when the page asks in the chat, over the questions, with the way back to them and the answer chosen kept (draft $draft)",
    async ({ draft, offered }) => {
      await placedUnderAsk(draft, offered);
      await pick("Weekly");
      const before = typing();
      // What a screen reader is told of an offer: there before one comes.
      const told = document.querySelector("output");
      await click(button("Ask from the page"));
      const shown = {
        after: typing(),
        offered:
          offered === undefined
            ? null
            : (document.querySelector('[data-slot="ask-offer"]')?.textContent ??
              ""),
        said: told?.isConnected === true ? told.textContent : null,
      };
      await click(button("Back to the 2 questions"));

      expect({ before, ...shown, kept: picked("Weekly") }).toStrictEqual({
        before: false,
        after: true,
        offered: offered === undefined ? null : `Also ask: ${offered}`,
        said:
          offered === undefined
            ? ""
            : `Kept out of your draft, to add to it: What is this about? “${offered}”`,
        kept: true,
      });
    }
  );

  it.each(["Type instead", "Escape"])(
    "keeps the focus on the way back to the questions when the person types instead (%s) while the box is off",
    async (how) => {
      await placed("");
      if (how === "Escape") {
        choice("Daily").focus();
        await press("Escape");
      } else {
        await click(button("Type instead"));
      }

      expect({
        off: says("Off until an AI provider is connected"),
        focused: document.activeElement?.getAttribute("aria-label"),
      }).toStrictEqual({ off: true, focused: "Back to the 2 questions" });
    }
  );

  it("sends nothing while there is no model to answer, and shows how to connect an AI provider", async () => {
    const { sent } = await placed("");
    await pick("Weekly");
    await click(button("Next"));
    await pick("Me");
    const sendDisabled = button("Send answer").disabled;
    await click(button("Send answer"));

    expect({
      sendDisabled,
      sent,
      connect: says("Ask your IT team to connect an AI provider."),
    }).toStrictEqual({ sendDisabled: true, sent: [], connect: true });
  });
});

describe(answersText, () => {
  it("sends one answer alone, the person's own words trimmed", () => {
    const [often] = asked.questions;
    if (often === undefined) {
      throw new Error("No question");
    }
    const one: ChatAsked = { callId: "c", questions: [often] };
    expect([
      answersText(one, [{ picked: [0] }]),
      answersText(one, [{ picked: [], own: " Every other week " }]),
    ]).toStrictEqual(["Daily", "Every other week"]);
  });
});

describe(pendingAsk, () => {
  const at = "2026-10-27T10:00:00.000Z";
  const reply = (id: number): ChatMessage => ({
    id,
    role: "assistant",
    text: "",
    code: [],
    tools: [],
    asked,
    end: "done",
    at,
  });

  it("waits on the latest reply's questions while nothing runs and nothing was said since", () => {
    const result: ChatMessage = {
      id: 2,
      role: "result",
      callId: "call-1",
      text: "Asked.",
      failed: false,
      at,
    };
    const answer: ChatMessage = { id: 3, role: "user", text: "Weekly", at };
    expect([
      pendingAsk([reply(1), result], false)?.callId,
      pendingAsk([reply(1), result], true),
      pendingAsk([reply(1), result, answer], false),
    ]).toStrictEqual(["call-1", undefined, undefined]);
  });

  it("waits on no questions the tool refused, their result failed, however late it came", () => {
    const refusal: ChatMessage = {
      id: 2,
      role: "result",
      callId: "call-1",
      text: "askQuestions refused: ask at most 2 questions here.",
      failed: true,
      at,
    };
    expect({
      refused: pendingAsk([reply(1), refusal], false),
      // The reply first, its refusal after it: held only until then.
      before: pendingAsk([reply(1)], false)?.callId,
      after: pendingAsk([reply(1), refusal], false),
    }).toStrictEqual({
      refused: undefined,
      before: "call-1",
      after: undefined,
    });
  });
});
