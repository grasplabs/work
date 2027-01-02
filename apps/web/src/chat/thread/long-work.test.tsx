// @vitest-environment happy-dom
import type {
  ChatMessage,
  ChatPartial,
  ChatWriting,
} from "@grasp-os/shared/chat";
import type { ChatPlanNeed } from "@grasp-os/shared/chat-plans";
import type {
  ChatDocumentWritten,
  ChatWorkWritten,
} from "@grasp-os/shared/chat-task";
import { sheetComing } from "@grasp-os/shared/sheet-coming";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, createContext, use } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ChatThread } from "./thread.tsx";

// Work that takes a while, in the chat's thread: the steps as they stand
// now, and the documents it wrote, to open and to save.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const at = "2026-11-11T09:00:00.000Z";

const asked: ChatMessage = {
  id: 1,
  role: "user",
  text: "Compare our suppliers.",
  at,
};

const replies = (
  id: number,
  text: string,
  documents?: ChatDocumentWritten[]
): Extract<ChatMessage, { role: "assistant" }> => ({
  id,
  role: "assistant",
  text,
  code: [],
  tools: [],
  end: "done",
  ...(documents === undefined ? {} : { calls: true, documents }),
  at,
});

const result = (
  id: number,
  callId: string,
  more: {
    failed?: boolean;
    done?: number;
    waits?: number;
    empty?: boolean;
    wrote?: ChatWorkWritten;
    planNeeds?: ChatPlanNeed[];
  } = {}
): ChatMessage => ({
  id,
  role: "result",
  callId,
  text: "",
  failed: more.failed ?? false,
  at,
  ...(more.empty === true ? { steps: [] } : {}),
  ...(more.wrote === undefined ? {} : { wrote: more.wrote }),
  ...(more.planNeeds === undefined ? {} : { planNeeds: more.planNeeds }),
  ...(more.done === undefined
    ? {}
    : {
        steps: ["Read the offers", "Ask for the mailbox", "Compare them"].map(
          (text, index) => ({
            text,
            done: index < (more.done ?? 0),
            ...(index === more.waits ? { waits: true } : {}),
          })
        ),
      }),
});

const comparison = (callId: string, markdown: string): ChatDocumentWritten => ({
  callId,
  title: "Suppliers compared",
  markdown,
});

interface ThreadState {
  messages: readonly ChatMessage[];
  running: boolean;
  partial: ChatPartial | null;
}

const ThreadStateContext = createContext<ThreadState>({
  messages: [],
  running: false,
  partial: null,
});

const MountedThread = () => {
  const { messages, running, partial } = use(ThreadStateContext);
  return (
    <ChatThread
      chatId="chat-1"
      held={new Map()}
      loaded
      messages={messages}
      onRetry={undefined}
      partial={partial}
      running={running}
      sourceNames={new Map()}
      tools={[]}
    />
  );
};

const thread = async (
  messages: readonly ChatMessage[],
  running = false,
  partial: ChatPartial | null = null
) => {
  const router = createRouter({
    routeTree: createRootRoute({ component: MountedThread }),
    history: createMemoryHistory(),
    context: { core: {} },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const draw = (state: ThreadState) => (
    <I18nProvider i18n={i18n}>
      <ThreadStateContext value={state}>
        <RouterProvider router={router} />
      </ThreadStateContext>
    </I18nProvider>
  );
  await act(async () => {
    root = createRoot(host);
    root.render(draw({ messages, running, partial }));
    await router.load();
  });
  return (
    next: readonly ChatMessage[],
    nextRunning = running,
    nextPartial: ChatPartial | null = null
  ) => {
    act(() => {
      root?.render(
        draw({ messages: next, running: nextRunning, partial: nextPartial })
      );
    });
  };
};

const press = async (target: HTMLElement | undefined) => {
  await act(async () => {
    target?.click();
    await Promise.resolve();
  });
};

/** What the open document says. */
const reading = () =>
  document.querySelector('[role="dialog"]')?.textContent ?? "";

/** Waits until the open document's pages say `words`: they are drawn from its file. */
const drawn = async (words: string) => {
  await vi.waitFor(
    async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(reading()).toContain(words);
    },
    { timeout: 10_000 }
  );
};

const openers = () => [
  ...document.querySelectorAll<HTMLElement>(
    'button[aria-label^="Open the document"]'
  ),
];

/** An answer that writes `documents`. */
const writes = (...documents: ChatWriting[]): ChatPartial => ({
  text: "",
  code: [],
  tools: [],
  reasoning: "",
  documents,
});

/** The words of a document being written. */
const coming = () =>
  document.querySelector<HTMLElement>('[data-slot="document-coming"]');

/** The line of the document called "The move". */
const line = () =>
  document.querySelector('section[aria-label="Document: The move"]');

/** Waits until what is written says `words`: they come in a beat after the thread. */
const comes = async (words: string) => {
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    expect(coming()?.textContent).toContain(words);
  });
};

/** Waits until `count` documents can be opened: under an answer that goes on, they come in a beat after it. */
const opens = async (count: number) => {
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    expect(openers()).toHaveLength(count);
  });
};

/** What the card says that `opener` opens. */
const saidOn = (opener: HTMLElement | undefined) =>
  opener?.closest("section")?.textContent ?? "";

describe("work that takes a while, in its chat", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("shows its steps once, as they stand now, and which it is at", async () => {
    await thread(
      [
        asked,
        replies(2, ""),
        result(3, "call-1", { done: 0 }),
        replies(4, ""),
        result(5, "call-2", { done: 1, waits: 1 }),
      ],
      true
    );
    const steps = [...document.querySelectorAll('[aria-label="Steps"] > li')];
    expect(
      steps.map((step) => [step.textContent, step.getAttribute("aria-current")])
    ).toStrictEqual([
      ["Read the offers, Done", null],
      ["Ask for the mailbox, Waiting for you", null],
      ["Compare them", "step"],
    ]);
  });

  it("shows a document as it was written last, opens it whole and saves it", async () => {
    const latest = `# Suppliers compared\n\nC is the cheapest.\n\n${"All of it. ".repeat(200)}The end.`;
    const picture = "[A chart](https://pictures.example/?q=secret)";
    await thread([
      asked,
      replies(2, "", [comparison("call-1", "A is the cheapest.")]),
      result(3, "call-1"),
      replies(4, "", [comparison("call-2", `${latest}\n\n!${picture}`)]),
      result(5, "call-2"),
      replies(6, "Take C."),
    ]);
    const cards = openers().map(saidOn);
    const saved: { name: string; text: Promise<string> }[] = [];
    let file: Blob | undefined;
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      file = blob instanceof Blob ? blob : undefined;
      return "blob:document";
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function save(this: HTMLAnchorElement) {
        saved.push({
          name: this.download,
          text: file?.text() ?? Promise.resolve(""),
        });
      }
    );
    await press(openers()[0]);
    await drawn("The end.");
    const dialog = document.querySelector('[role="dialog"]');
    await press(
      dialog?.querySelector<HTMLElement>('button[aria-label="Other files"]') ??
        undefined
    );
    await vi.waitFor(() => {
      expect(document.querySelector('[role="menuitem"]')).not.toBeNull();
    });
    await press(
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        ({ textContent }) => textContent.includes("Markdown")
      )
    );
    await vi.waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect({
      cards: cards.length,
      named: cards[0]?.includes("Suppliers compared"),
      // Its title names it, its tab and its page, and isn't said again there.
      titles: dialog?.textContent.split("Suppliers compared").length,
      saved: await Promise.all(
        saved.map(async ({ name, text }) => [name, await text])
      ),
    }).toStrictEqual({
      cards: 1,
      named: true,
      titles: 4,
      // A picture is a link there too: the file loads nothing by itself.
      saved: [["Suppliers-compared.md", `${latest}\n\n${picture}`]],
    });
  });

  it("shows a document's words while they come, for the eye alone, beside the one already there", async () => {
    const markdown = `# Costs\n\n${"Long ago. ".repeat(400)}\n\n## Now\n\n${"Since then. ".repeat(200)}\n\n## Next\n\nC is **cheapest**, see [the offer](https://offers.example/c) and ![a chart](https://pictures.example/?q=secret) and ![more](https://pictures.example/?q=se`;
    await thread(
      [
        asked,
        replies(2, "", [comparison("call-1", "Take C.")]),
        result(3, "call-1"),
      ],
      true,
      writes({ callId: "call-2", title: "Costs", format: "word", markdown })
    );
    await comes("C is cheapest, see the offer");
    const words = coming()?.textContent ?? "";
    expect({
      rows: [
        ...document.querySelectorAll('section[aria-label^="Document"]'),
      ].map((row) => [
        row.getAttribute("aria-label"),
        row.querySelectorAll("button").length,
      ]),
      line: document.body.textContent.includes("Writing"),
      inert: coming()?.inert,
      spoken: coming()?.closest("[aria-live=polite]") ?? null,
      pictures: coming()?.querySelectorAll("img[src]").length,
      markup: /[#*[\]]|https/u.test(words),
      oldest: words.includes("Long ago."),
    }).toStrictEqual({
      rows: [
        ["Document: Suppliers compared", 2],
        ["Document: Costs", 0],
      ],
      line: true,
      inert: true,
      spoken: null,
      pictures: 0,
      markup: false,
      oldest: false,
    });
  });

  it("shows slides being written as their words, their title once, and no kind of file until it is known", async () => {
    await thread(
      [asked],
      true,
      writes({
        callId: "call-1",
        title: "The move",
        markdown:
          "# The move\n\nIn March\n\n---\n\n## Costs\n\n```sh\nls desks\n```\n\n- Twelve desks\n-",
      })
    );
    await comes("Twelve desks");
    const words = coming()?.textContent ?? "";
    expect(words).toContain("In March");
    expect(words).not.toMatch(/The move|---|#/u);
    // Code too: no button that would do nothing.
    expect(words).toContain("ls desks");
    expect(coming()?.querySelectorAll("button")).toHaveLength(0);
    expect(
      document.querySelector('section[aria-label="Document: The move"]')
        ?.textContent
    ).toBe("The move");
  });

  it("shows which document is being changed before its first new words, with no empty room under it", async () => {
    const change = {
      callId: "call-1",
      kind: "change" as const,
      title: "The move",
    };
    const show = await thread(
      [asked],
      true,
      writes({ ...change, markdown: "" })
    );
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(line()).not.toBeNull();
    });
    expect(coming()).toBeNull();
    // A heading alone isn't the document's title, and more changes are one line, over the newest words.
    show(
      [asked],
      true,
      writes(
        { ...change, markdown: "in April" },
        { ...change, callId: "call-2", markdown: "## Costs in April" },
        { ...change, callId: "call-3", markdown: "" }
      )
    );
    await comes("Costs in April");
    expect(
      document.querySelectorAll('section[aria-label="Document: The move"]')
    ).toHaveLength(1);
    // Another's words never stand under the line of one that has none.
    show(
      [asked],
      true,
      writes(
        { ...change, markdown: "in April" },
        { ...change, callId: "call-2", title: "Budget", markdown: "" }
      )
    );
    await vi.waitFor(() => {
      expect(
        document.querySelector('section[aria-label="Document: Budget"]')
      ).not.toBeNull();
    });
    expect(coming()).toBeNull();
  });

  it("keeps a change on its line, by its kind of file, until its result is there, and never the version before as done", async () => {
    const stored: ChatMessage[] = [
      asked,
      {
        ...replies(2, ""),
        calls: true,
        documents: [
          {
            callId: "call-1",
            title: "The move",
            format: "pdf",
            markdown: "In March",
          },
        ],
      },
      {
        id: 3,
        role: "result",
        callId: "call-1",
        text: "",
        failed: false,
        wrote: { version: 1 },
        at,
      },
      {
        ...replies(4, ""),
        calls: true,
        changes: [{ callId: "call-2", title: "the move" }],
      },
    ];
    const show = await thread(stored, true);
    await vi.waitFor(() => {
      expect(line()?.textContent).toBe("The movePDF");
    });
    expect(openers()).toHaveLength(0);
    show(
      [
        ...stored,
        {
          id: 5,
          role: "result",
          callId: "call-2",
          text: "",
          failed: false,
          wrote: {
            version: 2,
            work: { title: "The move", format: "pdf", markdown: "In April" },
          },
          at,
        },
      ],
      true
    );
    await opens(1);
  });

  it("shows a document's words before its title came, and that it writes, not what an earlier search found", async () => {
    await thread(
      [
        asked,
        {
          ...replies(2, ""),
          calls: true,
          tools: [
            { callId: "search", tool: "webSearch", codeBefore: 0, input: {} },
          ],
        },
        {
          id: 3,
          role: "result",
          callId: "search",
          text: "",
          failed: false,
          webSources: [{ title: "", url: "https://nos.nl/1", host: "nos.nl" }],
          at,
        },
      ],
      true,
      writes({ callId: "call-1", markdown: "# The move\n\nIn March we" })
    );
    await comes("In March we");
    expect(
      document.querySelectorAll('section[aria-label^="Document"]')
    ).toHaveLength(0);
    expect(document.body.textContent).toContain("Writing");
    expect(document.body.textContent).not.toContain("Reading");
  });

  it("shows a plan and a spreadsheet while they come, each by what it is", async () => {
    await thread(
      [asked],
      true,
      writes(
        {
          callId: "call-1",
          kind: "plan",
          title: "Contacts",
          markdown: "## What you'll get\n\nOne page",
        },
        {
          callId: "call-2",
          kind: "sheet",
          title: "Budget",
          markdown: sheetComing(
            [
              {
                name: "Costs",
                columns: [{ name: "What" }, { name: "Total" }],
                rows: [["a|b*c*", { formula: "B2*C2" }]],
              },
            ],
            true
          ),
        }
      )
    );
    await comes("a|b*c*");
    expect(
      [...document.querySelectorAll("section")].map((row) => [
        row.getAttribute("aria-label"),
        row.textContent,
      ])
    ).toStrictEqual([
      ["Plan: Contacts", "ContactsPlan"],
      ["Document: Budget", "BudgetExcel"],
    ]);
    expect(
      [...(coming()?.querySelectorAll("th, td") ?? [])].map(
        ({ textContent }) => textContent
      )
    ).toStrictEqual(["What", "Total", "a|b*c*", "=B2*C2"]);
    expect(coming()?.querySelectorAll("button")).toHaveLength(0);
  });

  it("keeps a plan's words while the apps it needs are looked up, until its card is there", async () => {
    const planned = {
      callId: "call-1",
      parts: [
        {
          kind: "app" as const,
          name: "Contacts",
          does: "Each contact",
          needs: ["Outlook"],
        },
      ],
      who: "Sales",
      markdown: "One page",
    };
    const stored = { ...replies(2, ""), calls: true as const, planned };
    const rerender = await thread([asked, stored], true);
    await comes("One page");
    // Without unmounting or waiting a tick: the plan card takes the place of its words at once.
    rerender(
      [
        asked,
        stored,
        result(3, "call-1", {
          planNeeds: [
            {
              source: "native",
              provider: "microsoft",
              name: "Outlook",
              parts: ["app"],
            },
          ],
        }),
      ],
      true
    );
    expect(coming()).toBeNull();
    expect(
      document.querySelector('button[aria-label="Review the plan: Contacts"]')
    ).not.toBeNull();
    act(() => {
      root?.unmount();
    });
    await thread([asked, stored]);
    expect(coming()).toBeNull();
    act(() => {
      root?.unmount();
    });
    await thread([asked, stored, result(3, "call-1", { failed: true })], true);
    expect(coming()).toBeNull();
  });

  it("shows a Soul as it is written, as plain text, until its card is there or it is refused", async () => {
    const playbook = "# Name the *week*.\nAsk first.";
    await thread(
      [asked],
      true,
      writes({
        callId: "call-1",
        kind: "soul",
        title: "Fay",
        markdown: playbook,
      })
    );
    await comes(playbook);
    expect(
      document.querySelector('section[aria-label="Soul: Fay"]')?.textContent
    ).toBe("FaySoul");
    const stored = {
      ...replies(2, ""),
      calls: true as const,
      soul: {
        callId: "call-1",
        name: "Fay",
        role: "Writes our quotes",
        starter: "quotes" as const,
        playbook,
      },
    };
    const shown = async (...results: ReturnType<typeof result>[]) => {
      act(() => {
        root?.unmount();
      });
      await thread([asked, stored, ...results], true);
      return {
        coming: coming() !== null,
        card: document.body.textContent?.includes("How Fay works"),
      };
    };
    await expect(shown()).resolves.toStrictEqual({ coming: true, card: false });
    await expect(
      shown(result(3, "call-1", { failed: true }))
    ).resolves.toStrictEqual({ coming: false, card: false });
    await shown(result(3, "call-1"));
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(document.body.textContent).toContain("How Fay works");
    });
    expect(coming()).toBeNull();
  });

  it("shows a document written again once, as its new words, and as it was if that fails", async () => {
    const before = [
      asked,
      replies(2, "", [comparison("call-1", "Take C.")]),
      result(3, "call-1"),
    ];
    const again = { callId: "call-2", title: "suppliers compared" };
    await thread(before, true, writes({ ...again, markdown: "Take D." }));
    await comes("Take D.");
    expect(openers()).toHaveLength(0);
    act(() => {
      root?.unmount();
    });
    await thread(
      [
        ...before,
        { ...replies(4, "", [{ ...again, markdown: "Take" }]), end: "failed" },
      ],
      true
    );
    await opens(1);
    expect(coming()).toBeNull();
  });

  it("keeps the document in place until its call is done, and lets it go once the turn stopped", async () => {
    const stored = [asked, replies(2, "", [comparison("call-1", "Take C.")])];
    await thread(stored, true);
    await comes("Take C.");
    expect(openers()).toHaveLength(0);
    act(() => {
      root?.unmount();
    });
    await thread([...stored, result(3, "call-1")], true);
    await opens(1);
    expect(coming()).toBeNull();
    act(() => {
      root?.unmount();
    });
    await thread(stored);
    expect(coming()).toBeNull();
    expect(document.body.textContent).not.toContain("Take C.");
  });

  it("opens any version of a document, and says what changed in it", async () => {
    const more = { id: 4, role: "user", text: "C is dearer.", at } as const;
    await thread([
      asked,
      replies(2, "", [comparison("call-1", "Take C.\n\nIt costs 10.")]),
      result(3, "call-1", { wrote: { version: 1 } }),
      more,
      replies(5, ""),
      result(6, "call-2", {
        wrote: {
          version: 2,
          work: {
            title: "Suppliers compared",
            markdown: "Take C.\n\nIt costs 12.",
            changed: "The price of C",
          },
        },
      }),
      replies(7, "Done."),
    ]);
    const [first, second] = openers();
    await press(second);
    expect(reading()).toContain("The price of C");
    await drawn("It costs 12.");
    await press(
      [
        ...document.querySelectorAll<HTMLElement>('[role="dialog"] button'),
      ].find(({ textContent }) => textContent === "What changed")
    );
    expect(reading()).toContain("Removed: 10Added: 12");
    await press(first);
    await drawn("It costs 10.");
    expect(reading()).not.toContain("It costs 12.");
    expect(
      document.querySelector<HTMLSelectElement>('select[aria-label="Version"]')
        ?.value
    ).toBe("0");
  });

  it("shows nothing once the steps list is cleared", async () => {
    await thread([
      asked,
      replies(2, ""),
      result(3, "call-1", { done: 0 }),
      replies(4, ""),
      result(5, "call-2", { empty: true }),
      replies(6, "Couldn't read the offers."),
    ]);
    expect(document.querySelector('[aria-label="Steps"]')).toBeNull();
  });

  it("shows no document of a call that was cut off or refused, even when an earlier response reused its call ID", async () => {
    await thread([
      asked,
      replies(2, "", [comparison("1", "First version.")]),
      result(3, "1"),
      replies(4, "", [
        { callId: "1", title: "Refused report", markdown: "Half of" },
      ]),
      result(5, "1", { failed: true }),
      replies(6, "", [
        { callId: "1", title: "Cut off report", markdown: "Half of" },
      ]),
    ]);
    expect(openers()).toHaveLength(1);
    expect(saidOn(openers()[0])).toContain("Suppliers compared");
  });

  it("keeps showing a live working line after an answer is sent back", async () => {
    await thread(
      [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [{ callId: "c1", code: "1", description: "Read offers" }],
          tools: [],
          end: "done",
          calls: true,
          at,
        },
        result(3, "c1"),
        // Sent back: empty done reply without calls while the turn still runs.
        replies(4, ""),
      ],
      true
    );
    expect(document.querySelector('[data-slot="working"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain("Worked");
  });

  it("labels a folded progress note as Worked and shows a written document while the turn runs", async () => {
    await thread(
      [
        asked,
        {
          ...replies(2, "Writing it up.", [
            comparison("call-1", "C is the cheapest."),
          ]),
          taskCall: true,
        },
        result(3, "call-1"),
      ],
      true
    );
    expect(openers()).toHaveLength(1);
    expect(saidOn(openers()[0])).toContain("Suppliers compared");

    await thread([
      asked,
      {
        ...replies(2, "Starting the comparison."),
        calls: true,
        taskCall: true,
      },
      result(3, "call-1", { done: 3 }),
      replies(4, "Take C."),
    ]);
    expect(document.body.textContent).toContain("Worked");
    expect(document.body.textContent).not.toContain("Thought");
  });
});
