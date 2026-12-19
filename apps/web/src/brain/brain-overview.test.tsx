// @vitest-environment happy-dom
import type { Workspace } from "@grasp-os/shared/brain";
import type { ChatListUpdate } from "@grasp-os/shared/chat";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { atlasOf } from "./brain-atlas.ts";
import { BrainOverview } from "./brain-overview.tsx";
import { buildBrain } from "./brain.ts";
import type { Brain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The Brain's overview is a shelf of the company's pages, space by space, each a sheet of paper in
// a pocket: under the pocket what the page is, on the sheet the rest of it, never the same
// sentence twice. A search and a choice of space narrow it; the 3D map is a press away.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const financeDoes =
  "Pays suppliers, invoices clients and closes the books each month.";

/** The test company, with what its finance team does in its admin's words. */
const company = (): Workspace => {
  const ws = testWorkspace();
  return {
    ...ws,
    teams: ws.teams.map((team) =>
      team.id === "team-finance" ? { ...team, does: financeDoes } : team
    ),
  };
};

/** The overview of `ws`'s brain on a page with the brain's routes, as the app has them, for an admin or not; and how often the map was opened. */
const shown = async (
  ws: Workspace,
  brain: Brain = buildBrain(ws),
  admin = false,
  pending = false,
  staff = false
) => {
  let skillPending = pending;
  let push: ((update: ChatListUpdate) => void) | undefined;
  const reads: string[] = [];
  let opened = 0;
  const rootRoute = createRootRoute({ component: Outlet });
  const routes = [
    "/brain/$noteId",
    "/brain/sources",
    "/brain/memories",
    "/brain/skills",
    "/brain/opportunities",
  ].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    })
  );
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <BrainOverview
        admin={admin}
        member={staff ? undefined : "person"}
        atlas={atlasOf(ws, brain)}
        brain={brain}
        onOpenMap={() => {
          opened += 1;
        }}
        workspace={ws}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page, ...routes]),
    history: createMemoryHistory(),
    context: {
      core: {
        withSession: async <T,>(read: (session: unknown) => Promise<T>) =>
          await read({
            chats: {
              watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
                push = onUpdate;
                return await Promise.withResolvers<never>().promise;
              },
            },
            skills: {
              suggestedSkill: async () => {
                reads.push("skills");
                return await Promise.resolve(
                  skillPending ? "a".repeat(64) : null
                );
              },
            },
            opportunities: {
              discovery: async (mode: string) => {
                reads.push(mode);
                return await Promise.resolve({ pending });
              },
            },
          }),
      },
    },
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
  const removeChat = async () => {
    skillPending = false;
    await act(async () => {
      push?.({
        kind: "changed",
        chats: [],
        removed: ["chat"],
        archived: 0,
        searchComplete: true,
      });
      await Promise.resolve();
    });
  };
  return { host, reads, removeChat, mapOpened: () => opened };
};

const texts = (host: ParentNode, selector: string): string[] =>
  [...host.querySelectorAll(selector)].map((each) =>
    (each.textContent ?? "").trim()
  );

/** The card of the page titled `title`. */
const card = (host: HTMLElement, title: string): HTMLElement => {
  const found = [...host.querySelectorAll("article")].find(
    (each) => each.querySelector("h3")?.textContent?.trim() === title
  );
  if (!found) {
    throw new Error(`No card for ${title}`);
  }
  return found;
};

/** What a card's sheet shows: the picture of the page in its pocket. */
const sheetOf = (article: HTMLElement): string =>
  article.querySelector('[aria-hidden="true"]')?.textContent ?? "";

/** The button whose words are `words`. */
const button = (host: HTMLElement, words: string): HTMLButtonElement => {
  const found = [...host.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === words
  );
  if (!found) {
    throw new Error(`No button ${words}`);
  }
  return found;
};

const press = async (target: HTMLElement): Promise<void> => {
  await act(async () => {
    target.click();
    await Promise.resolve();
  });
};

/** Types `words` into the search, as a person does. */
const search = async (host: HTMLElement, words: string): Promise<void> => {
  const field = host.querySelector<HTMLInputElement>('input[type="search"]');
  await act(async () => {
    if (field !== null) {
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(field, words);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.resolve();
  });
};

/** Where the Library's folders lead and what each says, for an admin or not; the page is put away after. */
const libraryLinks = async (
  admin: boolean
): Promise<{ to: string | null; says: string }[]> => {
  const { host } = await shown(company(), undefined, admin);
  const found = [...host.querySelectorAll("nav a")].map((each) => ({
    to: each.getAttribute("href"),
    says: (each.textContent ?? "").trim(),
  }));
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
  return found;
};

describe("the Brain's overview", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("heads the page with the company and what it is, and shelves its pages space by space, the Library last", async () => {
    const { host } = await shown(company());
    expect({
      title: host.querySelector("h1")?.textContent,
      line: host.textContent?.includes("Retail banking, 180 people."),
      spaces: texts(host, "h2"),
    }).toStrictEqual({
      title: "Example Bank",
      line: true,
      spaces: [
        "Company",
        "Front office",
        "Back office",
        "Other teams",
        "Tools & Systems",
        "Library",
      ],
    });
  });

  it("says what a team does under its pocket, and the rest of its page on the sheet, never the same sentence twice", async () => {
    const { host } = await shown(company());
    const finance = card(host, "Finance");
    const sheet = sheetOf(finance);
    expect({
      lead: finance.querySelector("p")?.textContent,
      onSheet: sheet.includes(financeDoes),
      said: finance.textContent?.split(financeDoes).length,
      size: sheet.includes("6 people."),
      interviewed: sheet.includes("Interviewed"),
    }).toStrictEqual({
      lead: financeDoes,
      onSheet: false,
      said: 2,
      size: true,
      interviewed: true,
    });
  });

  it("leads the company with its Vision page: its ambition under the pocket, why now on the sheet", async () => {
    const ws = company();
    const { host } = await shown(ws);
    const vision = card(host, "Vision page");
    expect({
      lead: vision.querySelector("p")?.textContent,
      onSheet: sheetOf(vision).includes(ws.vision.ambition),
      whyNow: sheetOf(vision).includes(ws.vision.whyNow),
    }).toStrictEqual({
      lead: ws.vision.ambition,
      onSheet: false,
      whyNow: true,
    });
  });

  it("shows a space's first pages while the whole shelf is browsed, and all of them once that space is chosen", async () => {
    const ws = company();
    // Two tools more than the test company's seven: one past the eight a space shows at first.
    const { host } = await shown({
      ...ws,
      tools: [
        ...ws.tools,
        {
          id: "tool-sharepoint",
          name: "SharePoint",
          teamIds: ["team-finance"],
          sourceId: "src-finance",
        },
        {
          id: "tool-teams",
          name: "Microsoft Teams",
          teamIds: ["team-service"],
          sourceId: "src-service",
        },
      ],
    });
    const tools = () =>
      [...host.querySelectorAll("section")].find(
        (each) => each.querySelector("h2")?.textContent === "Tools & Systems"
      );
    const before = tools()?.querySelectorAll("article").length;
    await press(button(host, "Show all 9 pages"));
    expect({
      before,
      after: tools()?.querySelectorAll("article").length,
      spaces: texts(host, "h2"),
      chosen: host.querySelector('[role="tab"][aria-selected="true"]')
        ?.textContent,
    }).toStrictEqual({
      before: 8,
      after: 9,
      spaces: ["Tools & Systems", "Library"],
      chosen: "Tools & Systems",
    });
  });

  it("stands each space's pages in one row while every space is browsed, and row under row once one is chosen", async () => {
    const { host } = await shown(company());
    const others = () =>
      [...host.querySelectorAll("section")].find(
        (each) => each.querySelector("h2")?.textContent === "Other teams"
      );
    const browsed = {
      inRow: others()?.querySelectorAll("[data-shelf-row] > article").length,
      cards: others()?.querySelectorAll("article").length,
    };
    await press(button(host, "Other teams"));
    expect({
      browsed,
      chosen: {
        inRow: others()?.querySelectorAll("[data-shelf-row] article").length,
        cards: others()?.querySelectorAll("article").length,
      },
    }).toStrictEqual({
      browsed: { inRow: browsed.cards, cards: browsed.cards },
      chosen: { inRow: 0, cards: browsed.cards },
    });
  });

  it("keeps the admin folders for staff without personal indicators", async () => {
    const { host, reads } = await shown(company(), undefined, true, true, true);
    expect(reads).toStrictEqual([]);
    expect(texts(host, "nav a").slice(-2)).toStrictEqual([
      "SkillsHow things are done here",
      "OpportunitiesWhat Grasp could take on",
    ]);
  });

  it("marks the library folders with live suggestions", async () => {
    const { host, removeChat, reads } = await shown(
      company(),
      undefined,
      true,
      true
    );
    expect(texts(host, "nav a").slice(-2)).toStrictEqual([
      "SkillsSuggested skills to review",
      "OpportunitiesSuggestions to review",
    ]);
    await removeChat();
    expect(texts(host, "nav a").slice(-2)).toStrictEqual([
      "SkillsHow things are done here",
      "OpportunitiesSuggestions to review",
    ]);
    expect(reads.filter((read) => read === "pending")).toHaveLength(1);
  });

  it("opens the Brain's own pages from the Library's folders, each its name and one line, its opportunities for an admin alone", async () => {
    const member = await libraryLinks(false);
    const admin = await libraryLinks(true);
    expect({
      member: member.map(({ to }) => to),
      admin: admin.map(({ to }) => to),
      says: admin.map(({ says }) => says),
    }).toStrictEqual({
      member: ["/brain/sources", "/brain/memories", "/brain/skills"],
      admin: [
        "/brain/sources",
        "/brain/memories",
        "/brain/skills",
        "/brain/opportunities",
      ],
      says: [
        expect.stringMatching(/^Sources\d+ sources?$/u),
        "MemoriesWhat the Brain remembers",
        "SkillsHow things are done here",
        "OpportunitiesWhat Grasp could take on",
      ],
    });
  });

  it("chooses a space from the tabs of every space, the shelf the chosen tab's panel", async () => {
    const { host } = await shown(company());
    const tabs = () => texts(host, '[role="tablist"] [role="tab"]');
    const chosen = () =>
      host.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
    const before = { tabs: tabs(), chosen: chosen() };
    await press(button(host, "Company"));
    expect({
      list: host.querySelector('[role="tablist"]')?.getAttribute("aria-label"),
      before,
      after: {
        chosen: chosen(),
        spaces: texts(host, '[role="tabpanel"] h2'),
      },
    }).toStrictEqual({
      list: "Spaces",
      before: {
        tabs: [
          "All",
          "Company",
          "Front office",
          "Back office",
          "Other teams",
          "Tools & Systems",
        ],
        chosen: "All",
      },
      after: { chosen: "Company", spaces: ["Company"] },
    });
  });

  it("finds the pages that hold every word searched, and offers the way back when none does", async () => {
    const { host } = await shown(company());
    await search(host, "books suppliers");
    const found = texts(host, "h3");
    await search(host, "nowhere to be found");
    const none = {
      said: host.textContent?.includes("No pages match “nowhere to be found”"),
      cards: host.querySelectorAll("article").length,
    };
    await press(button(host, "Clear search"));
    expect({
      found,
      none,
      back: host.querySelectorAll("article").length > 0,
    }).toStrictEqual({
      found: ["Finance"],
      none: { said: true, cards: 0 },
      back: true,
    });
  });

  it("says when the Brain holds nothing yet, and still opens the 3D map", async () => {
    const ws = company();
    const { host, mapOpened } = await shown(ws, { notes: [], edges: [] });
    const said = host.textContent?.includes("Nothing in the Brain yet");
    const searchShown = host.querySelector('input[type="search"]') !== null;
    await press(button(host, "3D Map"));
    expect({
      said,
      searchShown,
      opened: mapOpened(),
      library: texts(host, "h2"),
    }).toStrictEqual({
      said: true,
      searchShown: false,
      opened: 1,
      library: ["Library"],
    });
  });
});
