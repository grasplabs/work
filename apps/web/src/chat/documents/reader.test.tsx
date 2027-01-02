// @vitest-environment happy-dom
import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatSheet } from "@grasp-os/shared/chat-task";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { withQuote } from "../composer/quote.ts";
import { Question } from "../thread/thread-question.tsx";
import { askedAbout } from "./about-file.tsx";
import { ChangesView } from "./changes-view.tsx";
import { useDocuments } from "./documents.ts";
import { ChatDocuments } from "./reader.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const at = "2026-11-11T09:00:00.000Z";

const shows = (children: ReactNode): HTMLElement => {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(<I18nProvider i18n={i18n}>{children}</I18nProvider>);
  });
  return host;
};

/** An answer that wrote `title` in a call `callId`, which other answers may have used too. */
const wrote = (
  id: number,
  callId: string,
  title: string,
  version: number,
  format: "word" | "pdf" = "word"
): ChatMessage[] => [
  { id, role: "user", text: "And now?", at },
  {
    id: id + 1,
    role: "assistant",
    text: "",
    code: [],
    tools: [],
    end: "done",
    calls: true,
    documents: [{ callId, title, markdown: `${title} ${version}.`, format }],
    at,
  },
  {
    id: id + 2,
    role: "result",
    callId,
    text: "",
    failed: false,
    wrote: { version },
    at,
  },
];

const Opens = ({
  callId,
  title,
  version = 2,
}: {
  callId: string;
  title: string;
  version?: number;
}) => {
  const documents = useDocuments();
  return (
    <button
      data-title={title}
      onClick={() => {
        documents?.open({ callId, title, markdown: "", version });
      }}
      type="button"
    >
      {title}
    </button>
  );
};

const press = (button: Element | null | undefined) => {
  act(() => {
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};

const escape = () => {
  act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
  });
};

const over = () =>
  document.querySelector<HTMLElement>("[data-over]")?.dataset.over;

const pressed = () => document.querySelector("[aria-pressed]");

/** The chat's first "Plan" to open, and whether an older version is read, over it. */
const reads = (messages: readonly ChatMessage[]) => (
  <ChatDocuments
    messages={messages}
    over={({ file }) => <p data-older={file.older} />}
  >
    <Opens callId="p1" title="Plan" version={1} />
  </ChatDocuments>
);

const which = () =>
  document.querySelector<HTMLElement>("[data-which]")?.dataset.which;

const older = () =>
  document.querySelector<HTMLElement>("[data-older]")?.dataset.older;

const versionRead = () =>
  document.querySelector<HTMLSelectElement>("[role=dialog] select")?.value;

/** "April  plan" to open, and questions about it by its title, and about "April plan" by the name both files have. */
const asks = (messages: readonly ChatMessage[]) => (
  <ChatDocuments
    messages={messages}
    over={({ file }) => (
      <p data-over={file.name} data-reference={file.reference} />
    )}
  >
    <Opens callId="a2" title="April  plan" />
    <Question
      asked={undefined}
      chatId="chat"
      message={{ text: askedAbout("Shorter.", "April  plan"), at }}
    />
    <Question
      asked={undefined}
      chatId="chat"
      message={{ text: askedAbout("Shorter.", "April plan.docx"), at }}
    />
  </ChatDocuments>
);

const reference = () =>
  document.querySelector<HTMLElement>("[data-reference]")?.dataset.reference;

const sheet = (names: readonly string[], amount: number): ChatSheet => ({
  title: "Budget",
  tabs: names.map((name) => ({
    name,
    columns: [{ name: "N", type: "number" as const }],
    rows: Array.from({ length: 201 }, () => [amount]),
  })),
});

const versionOf = (shown: ChatSheet) => ({
  document: { ...shown, callId: "a" },
  found: { pages: new Map(), ids: new Map() },
});

describe("where a document is read", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("opens another document afresh, also one whose call had the same ID", () => {
    const messages = [
      ...wrote(1, "same", "Plan", 1),
      ...wrote(4, "p2", "Plan", 2),
      ...wrote(7, "same", "Letter", 1),
      ...wrote(10, "l2", "Letter", 2),
    ];
    shows(
      <ChatDocuments messages={messages}>
        <Opens callId="p2" title="Plan" />
        <Opens callId="l2" title="Letter" />
      </ChatDocuments>
    );
    press(document.querySelector('[data-title="Plan"]'));
    press(pressed());
    expect(pressed()?.getAttribute("aria-pressed")).toBe("true");
    press(document.querySelector('[data-title="Letter"]'));
    expect(document.querySelector("[role=dialog] h2")?.textContent).toBe(
      "Letter"
    );
    expect(pressed()?.getAttribute("aria-pressed")).toBe("false");
  });

  it("opens the cards of the chat over a document in that document's place, and folds the chat before it closes", () => {
    const messages = [
      ...wrote(1, "p1", "Plan", 2),
      ...wrote(4, "l1", "Letter", 2),
    ];
    shows(
      <ChatDocuments
        messages={messages}
        over={({ file, expanded, onExpanded }) => (
          <section data-expanded={expanded}>
            <button
              data-over={file.name}
              onClick={() => {
                onExpanded(true);
              }}
              type="button"
            >
              {file.name}
            </button>
            <ChatDocuments messages={messages}>
              <Opens callId="l1" title="Letter" />
            </ChatDocuments>
          </section>
        )}
      >
        <Opens callId="p1" title="Plan" />
      </ChatDocuments>
    );
    press(document.querySelector('[data-title="Plan"]'));
    expect(over()).toBe("Plan.docx");
    press(document.querySelector('[role=dialog] [data-title="Letter"]'));
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(1);
    expect(over()).toBe("Letter.docx");
    press(document.querySelector("[data-over]"));
    escape();
    expect(document.querySelector('[data-expanded="false"]')).not.toBeNull();
    escape();
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("says that a change goes to the newest while an older version is read, and shows the next once it is there", () => {
    const first = wrote(1, "p1", "Plan", 1);
    const second = wrote(4, "p2", "Plan", 2);
    const third = wrote(7, "p3", "Plan", 3);
    shows(reads([...first, ...second]));
    press(document.querySelector('[data-title="Plan"]'));
    expect([versionRead(), older()]).toStrictEqual(["0", "true"]);
    act(() => {
      root?.render(
        <I18nProvider i18n={i18n}>
          {reads([...first, ...second, ...third])}
        </I18nProvider>
      );
    });
    expect([versionRead(), older()]).toStrictEqual(["2", "false"]);
  });

  it("names the document over files that were sent about it without a word", () => {
    const host = shows(
      <ChatDocuments messages={wrote(1, "p1", "Plan", 1)}>
        <Question
          asked={undefined}
          chatId="chat"
          message={{ text: askedAbout("", "Plan.docx"), at }}
        />
      </ChatDocuments>
    );
    expect(host.querySelector('[title="Plan.docx"]')).not.toBeNull();
  });

  it("opens the document a question was about, not another whose file is called the same, also after its next version", () => {
    const both = [
      ...wrote(1, "a1", "April  plan", 1),
      ...wrote(4, "b1", "April plan", 1),
      ...wrote(7, "a2", "April  plan", 2),
      ...wrote(10, "b2", "April plan", 2),
    ];
    shows(asks(both));
    // The name alone could be either: it opens neither.
    const chips = document.querySelectorAll('[title="April plan.docx"]');
    expect(chips).toHaveLength(1);
    press(document.querySelector('[data-title="April  plan"]'));
    expect([over(), reference()]).toStrictEqual([
      "April plan.docx",
      "April  plan",
    ]);
    act(() => {
      root?.render(
        <I18nProvider i18n={i18n}>
          {asks([...both, ...wrote(13, "a3", "April  plan", 3)])}
        </I18nProvider>
      );
    });
    escape();
    expect(versionRead()).toBeUndefined();
    press(document.querySelector('[title="April plan.docx"]'));
    expect([
      document.querySelector("[role=dialog] h2")?.textContent,
      versionRead(),
    ]).toStrictEqual(["April  plan", "2"]);
  });

  it("opens a document whose title breaks off its line, not the one with a space there", () => {
    const broken = "April\nplan";
    const both = [
      ...wrote(1, "a1", "April plan", 1),
      ...wrote(4, "b1", broken, 1),
    ];
    const reading = (children: ReactNode) => (
      <ChatDocuments
        messages={both}
        over={({ file }) => (
          <p data-over={file.name} data-reference={file.reference} />
        )}
      >
        <Opens callId="b1" title={broken} version={1} />
        {children}
      </ChatDocuments>
    );
    shows(reading(null));
    press(document.querySelector("[data-title]"));
    const called = reference() ?? "";
    escape();
    act(() => {
      root?.render(
        <I18nProvider i18n={i18n}>
          {reading(
            <Question
              asked={undefined}
              chatId="chat"
              message={{ text: askedAbout("Shorter.", called), at }}
            />
          )}
        </I18nProvider>
      );
    });
    press(document.querySelector('[title="April plan.docx"]'));
    expect([
      called,
      document.querySelector("[role=dialog] h2")?.textContent,
    ]).toStrictEqual(["April↵plan", broken]);
  });

  it("knows a document by the name of an earlier file, and names the file that a change goes to over any version", () => {
    shows(
      <ChatDocuments
        messages={[
          ...wrote(1, "p1", "Plan", 1),
          ...wrote(4, "p2", "plan", 2, "pdf"),
        ]}
        over={({ file }) => <p data-over={file.name} data-which={file.id} />}
      >
        <Opens callId="p1" title="Plan" version={1} />
        <Question
          asked={undefined}
          chatId="chat"
          message={{ text: askedAbout("Shorter.", "Plan.docx"), at }}
        />
      </ChatDocuments>
    );
    press(document.querySelector('[title="plan.pdf"]'));
    const newest = [over(), which()];
    expect([versionRead(), ...newest]).toStrictEqual([
      "1",
      "plan.pdf",
      which(),
    ]);
    escape();
    press(document.querySelector('[data-title="Plan"]'));
    expect([versionRead(), over(), which()]).toStrictEqual(["0", ...newest]);
  });

  it("leaves words that are quoted as they are, also where they are a document's title", () => {
    const host = shows(
      <ChatDocuments messages={wrote(1, "p1", "Plan", 1)}>
        <Question
          asked={undefined}
          chatId="chat"
          message={{ text: withQuote("What is this?", "Plan"), at }}
        />
      </ChatDocuments>
    );
    expect(host.querySelector('[title="Plan.docx"]')).toBeNull();
  });

  it("names the tabs of changed cells where a version has another, and says how many it leaves out", () => {
    const host = shows(
      <ChangesView
        after={versionOf(sheet(["Costs"], 2))}
        before={versionOf(sheet(["Costs", "Old"], 1))}
      />
    );
    expect(host.querySelector("tbody th")?.textContent).toBe("Costs A2");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(200);
    // 201 cells that changed, and 201 with the name of the tab that went.
    expect(host.textContent).toContain("The first 200 of 403 changed cells.");
  });
});
