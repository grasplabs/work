// @vitest-environment happy-dom
import type { ChatMessage } from "@grasp-os/shared/chat";
import { teammateErrors, teammateIdSchema } from "@grasp-os/shared/teammates";
import type { Input, NameProposal } from "@grasp-os/shared/teammates";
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

import { tellDesks } from "../../teammates/sync.ts";
import { ChatThread } from "../thread/thread.tsx";
import { NameCard } from "./name-card.tsx";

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
  name: "Bodien",
  called: "Lily",
} satisfies NameProposal;

/**
 * Shows the card of a Soul; gives what was sent, and `elsewhere`, which gives
 * it another name in another tab, told here or not. Core is out of reach for
 * reads while `closed`, and refuses each change while `refused`.
 */
const render = async ({
  component = () => <NameCard proposal={proposal} />,
  closed = () => false,
  refused = () => false,
  now = "Bodien",
}: {
  component?: () => React.ReactNode;
  closed?: () => boolean;
  refused?: () => boolean;
  now?: string;
} = {}) => {
  const sent: Input<"update">[] = [];
  let teammate = {
    teammateId,
    generation: 1,
    name: now,
    role: "Answers mail",
    hue: 200,
    shape: "orb",
    variant: 7,
    management: { outsideMail: "review" },
  };
  const named = (name: string) => {
    teammate = { ...teammate, name, generation: teammate.generation + 1 };
  };
  const teammates = {
    get: async () => {
      await Promise.resolve();
      if (closed()) {
        throw teammateErrors.create("teammate.forbidden");
      }
      return teammate;
    },
    update: async (input: Input<"update">) => {
      await Promise.resolve();
      if (refused()) {
        throw teammateErrors.create("teammate.forbidden");
      }
      if (input.generation !== teammate.generation) {
        throw teammateErrors.create("teammate.conflict");
      }
      sent.push(input);
      if ("profile" in input) {
        named(input.profile.name);
      }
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
  await settled();
  return {
    sent,
    elsewhere: async (name: string, told: boolean) => {
      named(name);
      if (told) {
        await act(async () => {
          await tellDesks();
        });
      }
    },
  };
};

describe(NameCard, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("changes the name alone, only with a yes, and back again", async () => {
    const { sent } = await render();
    const before = [shown(), sent.length];
    await press("Yes, change it");
    const after = shown();
    await press("Undo");
    const profile = {
      role: "Answers mail",
      hue: 200,
      shape: "orb",
      variant: 7,
      outsideMail: "review",
    };

    expect(before[0]).toContain("Rename Bodien to Lily?");
    expect(before[1]).toBe(0);
    expect(after).toContain("Bodien is called Lily now.");
    expect(sent).toStrictEqual([
      { teammateId, generation: 1, profile: { ...profile, name: "Lily" } },
      { teammateId, generation: 2, profile: { ...profile, name: "Bodien" } },
    ]);
    expect(shown()).toContain("Yes, change it");
  });

  it("says why it didn't change, once, and changes at the next yes", async () => {
    let refused = true;
    const { sent } = await render({ refused: () => refused });
    await press("Yes, change it");
    const why = document.querySelectorAll("[role=alert]").length;
    refused = false;
    await press("Yes, change it");

    expect(why).toBe(1);
    expect(sent).toHaveLength(1);
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(shown()).toContain("Bodien is called Lily now.");
  });

  it("neither asks nor says it is done before it can tell, then says what is so", async () => {
    let closed = true;
    await render({ closed: () => closed, now: "Lily" });
    const before = shown();
    const whys = document.querySelectorAll("[role=alert]").length;
    closed = false;
    await press("Try again");
    await settled();

    expect(before).toContain("Another name for Bodien: Lily");
    expect(before).not.toContain("Rename");
    expect(before).not.toContain("Yes, change it");
    expect(whys).toBeLessThanOrEqual(1);
    expect(shown()).toContain("Bodien is called Lily now.");
  });

  it.each([
    ["Bodien", "Yes, change it"],
    ["Lily", "Undo"],
  ])(
    "never takes back a name given since, where the Soul was %s",
    async (now, answer) => {
      const told = await render({ now });
      await told.elsewhere("Mila", true);
      const known = [shown(), document.querySelectorAll("button").length];
      act(() => {
        root?.unmount();
      });
      document.body.innerHTML = "";
      // Changed before this card heard of it.
      const unaware = await render({ now });
      await unaware.elsewhere("Mila", false);
      await press(answer);

      expect(known).toStrictEqual([
        "The name was changed since. It’s Mila now.",
        0,
      ]);
      expect(told.sent).toStrictEqual([]);
      expect(unaware.sent).toStrictEqual([]);
      expect(shown()).toContain("It’s Mila now.");
      expect(document.querySelectorAll("button")).toHaveLength(0);
    }
  );

  it("says nothing went wrong where another device gave it that name first, or changes it back", async () => {
    const { elsewhere, sent } = await render();
    await elsewhere("Lily", false);
    await press("Yes, change it");
    const renamed = shown();
    const renamedAlert = document.querySelector("[role=alert]");
    await elsewhere("Bodien", true);

    expect(sent).toStrictEqual([]);
    expect(renamed).toContain("Bodien is called Lily now.");
    expect(renamedAlert).toBeNull();
    expect(shown()).toContain("Rename Bodien to Lily?");
    expect(document.querySelector("[role=alert]")).toBeNull();
  });

  it("is under the answer that proposed it, and only for the last name proposed", async () => {
    const at = new Date().toISOString();
    const proposes = (id: number, called: string): ChatMessage[] => [
      { id, role: "user", text: `Be ${called}.`, at },
      {
        id: id + 1,
        role: "assistant",
        text: `${called} it could be.`,
        code: [],
        tools: [
          {
            callId: `call-${id}`,
            tool: "proposeName",
            codeBefore: 0,
            input: {},
          },
        ],
        end: "done",
        at,
      },
      {
        id: id + 2,
        role: "result",
        callId: `call-${id}`,
        text: "Shown on a card.",
        failed: false,
        at,
        rename: { ...proposal, called },
      },
    ];
    await render({
      component: () => (
        <ChatThread
          chatId="chat-1"
          held={new Map()}
          loaded
          messages={[...proposes(1, "Mila"), ...proposes(4, "Lily")]}
          onRetry={() => {
            // No retry in test.
          }}
          partial={null}
          running={false}
          sourceNames={new Map()}
          tools={[]}
        />
      ),
    });

    expect(shown()).toContain("Mila it could be.");
    expect(shown()).toContain("Rename Bodien to Lily?");
    expect(shown()).not.toContain("Rename Bodien to Mila?");
  });
});
