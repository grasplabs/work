// @vitest-environment happy-dom
import { teammateErrors, teammateIdSchema } from "@grasp-os/shared/teammates";
import type { Input, NoteProposal } from "@grasp-os/shared/teammates";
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

import { ChatThread } from "../thread/thread.tsx";
import { NoteCard } from "./note-card.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

Reflect.set(window, "matchMedia", (query: string) => ({
  matches: query.includes("reduce"),
  media: query,
  onchange: null,
  addEventListener: () => {
    // No media changes in tests.
  },
  removeEventListener: () => {
    // No media changes in tests.
  },
  dispatchEvent: () => false,
}));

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
const press = async (text: string) => {
  act(() => {
    [...document.querySelectorAll("button")]
      .find((each) => each.textContent?.trim() === text)
      ?.click();
  });
  await settled();
};
const shown = () => document.body.textContent;

const teammateId = teammateIdSchema.parse(
  "tm_00000000-0000-4000-8000-000000000001"
);
const proposal = {
  teammateId,
  name: "Fay",
  about: "jane@painite.example",
  says: "She wants every price without tax.",
  replaces: null,
  quote: "Jane wants every price without tax",
} satisfies NoteProposal;

/** Shows `component` beside a Soul that keeps `facts` about whoever is asked for and works by `playbook`; every read is refused while `closed` says so. */
const render = async (
  component: () => React.ReactNode,
  {
    facts = [],
    playbook = "",
    closed = () => false,
  }: { facts?: string[]; playbook?: string; closed?: () => boolean } = {}
) => {
  const sent: Input<"tell">[] = [];
  let kept = facts;
  let book = playbook;
  const teammates = {
    facts: async () => {
      if (closed()) {
        throw teammateErrors.create("teammate.forbidden");
      }
      return await Promise.resolve(kept);
    },
    get: async () => await Promise.resolve({ generation: 1 }),
    playbook: async () => await Promise.resolve({ items: [{ body: book }] }),
    tell: async (told: Input<"tell">) => {
      sent.push(told);
      const { about, says, replaces } = told;
      if (about === null) {
        book =
          replaces === null
            ? `${book}\n${says ?? ""}`
            : book.replace(replaces, says ?? "");
      } else {
        kept = [
          ...kept.filter((fact) => fact !== replaces),
          ...(says === null ? [] : [says]),
        ];
      }
      await Promise.resolve();
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { teammates: typeof teammates }) => Promise<T>
    ): Promise<T> => await action({ teammates }),
  };
  const router = createRouter({
    routeTree: createRootRoute({ component }),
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
  return sent;
};

describe(NoteCard, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("shows the exact words, whom they are about and what is kept, and sends just those with a yes", async () => {
    const sent = await render(() => <NoteCard note={proposal} />, {
      facts: ["Her crate is on hold."],
    });
    const before = shown();
    const forget = document.querySelector("button[aria-describedby]");
    const which = forget?.getAttribute("aria-describedby") ?? "";
    const described = document.querySelector(`[id="${which}"]`)?.textContent;
    await press("Yes, keep it");
    const after = shown();
    await press("Forget");

    expect(before).toContain(
      "Fay can use this in replies to jane@painite.example"
    );
    expect(before).toContain(proposal.says);
    expect(before).toContain(`You said: ${proposal.quote}`);
    expect([
      described,
      after.includes("Fay keeps to this from now on."),
    ]).toStrictEqual(["Her crate is on hold.", true]);
    expect(sent).toStrictEqual([
      {
        teammateId,
        about: proposal.about,
        says: proposal.says,
        replaces: null,
      },
      {
        teammateId,
        about: proposal.about,
        says: null,
        replaces: "Her crate is on hold.",
      },
    ]);
  });

  it("says before anything is forgotten that the chat it was said in keeps it", async () => {
    const stays =
      "What was said in a chat stays, and can still be used. Deleting that chat removes it there.";
    await render(() => <NoteCard note={proposal} />);
    const nothing = shown();
    await press("Yes, keep it");

    expect(nothing).not.toContain(stays);
    expect(shown()).toContain(stays);
  });

  it("shows the line a rule takes the place of, whether it stands already, and takes it back", async () => {
    const note = {
      ...proposal,
      about: null,
      says: "Write informally.",
      replaces: "Use a formal tone.",
    };
    const sent = await render(() => <NoteCard note={note} />, {
      playbook: "Write informally.",
    });
    const before = shown();
    await press("Undo");

    expect(before).toContain("In place of: Use a formal tone.");
    expect(before).toContain("Fay keeps to this from now on.");
    expect(shown()).toContain("Yes, keep it");
    expect(sent).toStrictEqual([
      {
        teammateId,
        about: null,
        says: note.replaces,
        replaces: note.says,
      },
    ]);
  });

  it("waits for a yes while the words a shorter rule is cut from still stand", async () => {
    const note = {
      ...proposal,
      about: null,
      says: "Write short.",
      replaces: "Always be formal. Write short.",
    };
    await render(() => <NoteCard note={note} />, { playbook: note.replaces });
    const before = shown();
    await press("Yes, keep it");

    expect(before).not.toContain("Fay keeps to this from now on.");
    expect(shown()).toContain("Fay keeps to this from now on.");
  });

  it("says that a longer rule isn't the shorter one, and leaves the yes", async () => {
    const note = { ...proposal, about: null, says: "Keep replies short" };
    await render(() => <NoteCard note={note} />, {
      playbook: "Keep replies shorter than ours.",
    });

    expect(shown()).toContain("Yes, keep it");
  });

  it("says why it can't tell what is kept, with no yes until it can", async () => {
    let closed = true;
    await render(() => <NoteCard note={proposal} />, {
      facts: ["Her crate is on hold."],
      closed: () => closed,
    });
    const before = shown();
    const why = document.querySelector("[role=alert]")?.textContent;
    closed = false;
    await press("Try again");

    expect(why).toBeTruthy();
    expect(before).not.toContain("Yes, keep it");
    expect(before).not.toContain("Nothing is kept");
    expect(shown()).toContain("Her crate is on hold.");
    expect(shown()).toContain("Yes, keep it");
  });

  it("is under the answer that proposed it", async () => {
    const at = new Date().toISOString();
    await render(() => (
      <ChatThread
        chatId="chat-1"
        held={new Map()}
        loaded
        messages={[
          { id: 1, role: "user", text: "Keep it.", at },
          {
            id: 2,
            role: "assistant",
            text: "Shall I keep this?",
            code: [],
            tools: [
              {
                callId: "call-note",
                tool: "proposeNote",
                codeBefore: 0,
                input: {},
              },
            ],
            end: "done",
            at,
          },
          {
            id: 3,
            role: "result",
            callId: "call-note",
            text: "Shown on a card.",
            failed: false,
            at,
            note: proposal,
          },
        ]}
        onRetry={() => {
          // No retry in test.
        }}
        partial={null}
        running={false}
        sourceNames={new Map()}
        tools={[]}
      />
    ));

    expect(shown()).toContain("Shall I keep this?");
    expect(shown()).toContain(proposal.says);
  });
});
