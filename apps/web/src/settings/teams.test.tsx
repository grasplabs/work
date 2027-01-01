// @vitest-environment happy-dom
import type {
  DirectoryPlacement,
  Member,
  OrganizationTeam,
} from "@grasp-os/shared/members";
import { staffListTeamRefusals } from "@grasp-os/shared/onboarding";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { Route } from "../routes/_shell.settings.teams.tsx";
import { scrolledByHand } from "../testing/scrolled-by-hand.ts";
import { untilShown } from "../testing/test-dom.ts";

// Settings › Members › Teams: creating a team and renaming one in its
// dialog, and deleting one, as the admin hears why Better Auth refused it
// (core's auth.ts, GRA-2055): in the dialog they are in, while it stays
// open. Core answers the reads; Better Auth's routes answer every change as
// `refusing` says.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await Route.options.component?.preload?.();

let root: Root | undefined;

const ada: Member = {
  userId: "ada",
  name: "Ada",
  email: "ada@acme.test",
  role: "user",
  joinedAt: "2026-10-01T09:00:00.000Z",
  suspension: null,
};

/** Someone the directory places, and a team of theirs. */
const boris = { userId: "boris", name: "Boris", email: "boris@acme.test" };
const sales = { id: "team-sales", name: "Sales" };

const nobodyToPlace: DirectoryPlacement = {
  unplaced: [],
  movers: [],
  pins: [],
};

/** `count` people without a team, by name as core lists them: "Person 01" first. */
const peopleToPlace = (count: number): DirectoryPlacement => ({
  ...nobodyToPlace,
  unplaced: Array.from({ length: count }, (_, at) => {
    const number = String(at + 1).padStart(2, "0");
    return {
      userId: `person-${number}`,
      name: `Person ${number}`,
      email: `person-${number}@acme.test`,
      department: "",
      departmentTeam: null,
    };
  }),
});

/** The first `count` of those people, each still in Legal, which their department no longer fills. */
const peopleToCheck = (count: number): DirectoryPlacement => ({
  ...nobodyToPlace,
  movers: peopleToPlace(count).unplaced.map((person) => ({
    ...person,
    department: "",
    team: { id: "team-legal", name: "Legal" },
  })),
});

/** The first `count` of those people, each kept out of Legal by hand; the first one kept in it. */
const peoplePinned = (count: number): DirectoryPlacement => ({
  ...nobodyToPlace,
  pins: peopleToPlace(count).unplaced.map(({ userId, name, email }, at) => ({
    userId,
    name,
    email,
    team: { id: "team-legal", name: "Legal" },
    kept: at === 0,
    pinnedAt: "2026-10-01T09:00:00.000Z",
  })),
});

/** `count` members of the organization, by name: "Person 001" first. */
const manyMembers = (count: number): Member[] =>
  Array.from({ length: count }, (_, at) => {
    const number = String(at + 1).padStart(3, "0");
    return {
      ...ada,
      userId: `person-${number}`,
      name: `Person ${number}`,
      email: `person-${number}@acme.test`,
    };
  });

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** Better Auth refusing every change with `code`, and what it was asked. */
const refusing = (code: string): string[] => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return await Promise.resolve(
      Response.json({ code, message: "Refused." }, { status: 409 })
    );
  });
  return asked;
};

/**
 * The Teams tab on a core that lists `teams` (one team, Sales, that Ada
 * is in, unless given), `placement` (nobody to place, unless given) and
 * `members` (Ada alone, unless given), each read once `answered` resolves; read again after each change, so a
 * team added to `teams` meanwhile shows. Until
 * core answers, the tab stands as its route's pending view, which shows at
 * once (`defaultPendingMs` 0). `loaded` ends once the tab is read.
 */
const shown = ({
  teams = [{ id: "team-sales", name: "Sales", memberIds: ["ada"] }],
  placement = nobodyToPlace,
  members = [ada],
  answered = Promise.resolve(true),
  staff = false,
}: {
  teams?: OrganizationTeam[];
  placement?: DirectoryPlacement;
  members?: Member[];
  answered?: Promise<boolean>;
  staff?: boolean;
} = {}) => {
  const session = {
    members: {
      teams: async () => {
        await answered;
        return [...teams];
      },
      list: async () => await Promise.resolve(members),
      directoryPlacement: async () => await Promise.resolve({ ...placement }),
    },
  };
  const core = {
    withSession: async <T,>(
      run: (reached: typeof session) => Promise<T>
    ): Promise<T> => await run(session),
  };
  const top = createRootRoute();
  // The shell's part: an admin signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "admin", staff } }),
  });
  const pageAt = {
    id: "/settings/teams",
    path: "/settings/teams",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ["/settings/teams"] }),
    context: { core },
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
  });
  const host = document.createElement("div");
  document.body.append(host);
  let loaded: Promise<void> = Promise.resolve();
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    loaded = router.load();
  });
  /** The tab read again, as the route does after a change: once it has. */
  const readAgain = async () => {
    const done = Promise.withResolvers<boolean>();
    const stop = router.subscribe("onResolved", () => {
      stop();
      done.resolve(true);
    });
    return await done.promise;
  };
  return { loaded, readAgain, router };
};

/** The Teams tab, once read. */
const shownRead = async (options?: Parameters<typeof shown>[0]) => {
  const { loaded, readAgain, router } = shown(options);
  await act(async () => {
    await loaded;
  });
  await settled();
  return { readAgain, router };
};

/** An element's words as a screen reader hears them: what is hidden from it left out. */
const wordsOf = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent?.trim() ?? "";
};

/** The last element matching `selector` with these words: a dialog's own over the page's. */
const found = (selector: string, words: string): HTMLElement => {
  const element = [
    ...document.querySelectorAll<HTMLElement>(selector),
  ].findLast(
    (each) =>
      wordsOf(each) === words || each.getAttribute("aria-label") === words
  );
  if (element === undefined) {
    throw new TypeError(`No ${selector} ${words}`);
  }
  return element;
};

const click = async (element: HTMLElement): Promise<void> => {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** The name typed into the open team dialog. */
const typedName = async (name: string): Promise<void> => {
  const input = document.querySelector<HTMLInputElement>(
    '[role="dialog"] input:not([type="search"])'
  );
  await act(async () => {
    if (input !== null) {
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(input, name);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.resolve();
  });
};

/** What the open dialog of `role` says. */
const dialogText = (role: "dialog" | "alertdialog"): string =>
  document.querySelector(`[role="${role}"]`)?.textContent ?? "";

/** What holds focus, as a screen reader names it; "the page" when nothing does. */
const focusedWords = (): string => {
  const focused = document.activeElement;
  return focused === null || focused === document.body
    ? "the page"
    : (focused.getAttribute("aria-label") ?? wordsOf(focused));
};

/** Opens the delete dialog of `name` from its row's menu, as a keyboard does. */
const askToDelete = async (name: string): Promise<void> => {
  const actions = found("button", `Actions for ${name}`);
  actions.focus();
  await click(actions);
  await click(found('[role="menuitem"]', "Delete"));
};

/** Presses the open delete dialog's Delete, from the keyboard. */
const pressDelete = async (): Promise<void> => {
  const answer = found('[role="alertdialog"] button', "Delete");
  answer.focus();
  await click(answer);
};

/** Presses Escape where focus is. */
const escape = async (): Promise<void> => {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await Promise.resolve();
  });
  await settled();
};

/** Better Auth answering each delete once `answer` is called, taking the team off what core lists. */
const deletingHeld = (teams: OrganizationTeam[], name: string) => {
  const held = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", async () => await held.promise);
  return {
    answer: async (
      response: Response = Response.json({ ok: true }),
      // Lets what it starts run: by default on the real clock.
      wait: () => Promise<void> = settled
    ) => {
      if (response.ok) {
        teams.splice(
          teams.findIndex((team) => team.name === name),
          1
        );
      }
      await act(async () => {
        held.resolve(response);
        await Promise.resolve();
      });
      await wait();
      await wait();
    },
  };
};

const threeTeams = (): OrganizationTeam[] => [
  { id: "team-sales", name: "Sales", memberIds: ["ada"] },
  { id: "team-support", name: "Support", memberIds: [] },
  { id: "team-legal", name: "Legal", memberIds: [] },
];

/** Deletes `name` as a keyboard does, then says what holds focus once the teams are read again. */
const focusAfterDeleting = async (
  teams: OrganizationTeam[],
  name: string
): Promise<string> => {
  const { readAgain } = await shownRead({ teams });
  vi.stubGlobal("fetch", async () => {
    teams.splice(
      teams.findIndex((team) => team.name === name),
      1
    );
    return await Promise.resolve(Response.json({ ok: true }));
  });
  const actions = found("button", `Actions for ${name}`);
  actions.focus();
  await click(actions);
  await click(found('[role="menuitem"]', "Delete"));
  const answer = found('[role="alertdialog"] button', "Delete");
  answer.focus();
  const read = readAgain();
  act(() => {
    answer.click();
  });
  await act(async () => {
    await read;
  });
  await settled();
  const focused = document.activeElement;
  const said =
    focused === null || focused === document.body
      ? "the page"
      : (focused.getAttribute("aria-label") ?? wordsOf(focused));
  act(() => {
    root?.unmount();
  });
  document.body.innerHTML = "";
  return said;
};

/** The people without a team as the page stands: who is listed, first and last, and what is said of the list. */
const toPlace = () => {
  const list = found('[role="list"], ul, ol', "Not in a team");
  const names = [...list.querySelectorAll("form button[aria-label]")].map(
    (picker) => picker.getAttribute("aria-label")?.replace("Team for ", "")
  );
  const section = list.closest("section");
  return {
    listed: names.length,
    first: names.at(0),
    last: names.at(-1),
    range:
      section?.querySelector('nav [aria-live="polite"]')?.textContent ?? null,
    count: /\d+ to place/u.exec(section?.textContent ?? "")?.[0],
  };
};

/** One of the other sections as the page stands: who is listed, first and last, and the range said. */
const listedIn = (title: string) => {
  const list = found("ul", title);
  const names = [...list.querySelectorAll('[data-slot="item-title"]')].map(
    wordsOf
  );
  return {
    listed: names.length,
    first: names.at(0),
    last: names.at(-1),
    range:
      list.closest("section")?.querySelector('nav [aria-live="polite"]')
        ?.textContent ?? null,
  };
};

/** Better Auth answering the next change once `refuse` is called: with a refusal. */
const refusalHeld = () => {
  const held = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", async () => await held.promise);
  return async (): Promise<void> => {
    await act(async () => {
      held.resolve(
        Response.json({ code: "REFUSED", message: "Refused." }, { status: 409 })
      );
      await held.promise;
    });
    await settled();
  };
};

/** The name a row shows. */
const nameIn = (row: Element | undefined): string | undefined =>
  row?.querySelector('[data-slot="item-title"]')?.textContent;

/** The people of the open team dialog as drawn: how many, first and last, and the place in the whole list the last one says. */
const peopleDrawn = () => {
  const rows = [
    ...document.querySelectorAll('[aria-label="People to tick"] li'),
  ];
  const last = rows.at(-1);
  return {
    drawn: rows.length,
    first: nameIn(rows[0]),
    last: nameIn(last),
    place: `${last?.getAttribute("aria-posinset")} of ${last?.getAttribute("aria-setsize")}`,
  };
};

/** Each drawn person row in the open team dialog: name, checkbox state, and any unsaved badge. */
const rowStates = () =>
  [...document.querySelectorAll('[aria-label="People to tick"] li')].map(
    (row) => ({
      name: nameIn(row),
      checked:
        row.querySelector('[role="checkbox"]')?.getAttribute("aria-checked") ===
        "true",
      pending: row.querySelector('[data-slot="badge"]')?.textContent ?? null,
    })
  );

/** Types `words` in the open team dialog's search. */
const searched = async (words: string): Promise<void> => {
  const input = found('input[type="search"]', "Find people");
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, words);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settled();
};

/** Presses the checkbox of `name` in the open team dialog. */
const ticked = async (name: string): Promise<void> => {
  const row = [
    ...document.querySelectorAll('[aria-label="People to tick"] li'),
  ].find((each) => each.textContent?.includes(name));
  const box = row?.querySelector<HTMLElement>('[role="checkbox"]');
  if (box === null || box === undefined) {
    throw new TypeError(`No checkbox for ${name}`);
  }
  await click(box);
};

/** Chooses Sales in the row of `name`. */
const chooseSales = async (name: string): Promise<void> => {
  await click(found("button", `Team for ${name}`));
  await click(found('[role="option"]', "Sales"));
};

/** Presses Add in the row of `name`. */
const pressAdd = async (name: string): Promise<void> => {
  const add = found("button", `Team for ${name}`)
    .closest("form")
    ?.querySelector<HTMLElement>('button[type="submit"]');
  if (add === null || add === undefined) {
    throw new TypeError(`No Add for ${name}`);
  }
  await click(add);
};

/** Every alert on the page, as a screen reader says it. */
const alerts = (): string[] =>
  [...document.querySelectorAll('[role="alert"]')].map(wordsOf);

/** Puts `name` in Sales from their row, on a core that then no longer lists them. */
const placeInSales = async (
  placement: DirectoryPlacement,
  name: string
): Promise<void> => {
  vi.stubGlobal("fetch", async () => {
    placement.unplaced = placement.unplaced.filter(
      (person) => person.name !== name
    );
    return await Promise.resolve(Response.json({ ok: true }));
  });
  await chooseSales(name);
  await pressAdd(name);
  await settled();
};

describe("Settings › Members › Teams", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("stands as the tab's skeleton until core answers, then lists its teams", async () => {
    const { promise: answered, resolve } = Promise.withResolvers<boolean>();
    const { loaded, router } = shown({ answered });
    // The tab's skeleton, as it shows: core hasn't answered, and the
    // router waits for the tab's reads.
    const skeleton = await untilShown('[aria-busy="true"]');
    const waiting = {
      busy: skeleton.getAttribute("aria-label"),
      teams: document.body.textContent.includes("Sales"),
      router: router.state.status,
    };
    resolve(true);
    await act(async () => {
      await loaded;
    });

    expect({
      waiting,
      answered: {
        busy: document.querySelector('[aria-busy="true"]') !== null,
        teams: found("button", "Sales") !== undefined,
        router: router.state.status,
      },
    }).toStrictEqual({
      waiting: { busy: "Loading…", teams: false, router: "pending" },
      answered: { busy: false, teams: true, router: "idle" },
    });
  });

  it("shows Grasp's staff the teams as they are, with nothing to change them by", async () => {
    await shownRead({
      staff: true,
      teams: [
        { id: "team-sales", name: "Sales", memberIds: ["ada"] },
        { id: "team-legal", name: "Legal", memberIds: [] },
      ],
      placement: {
        unplaced: [{ ...boris, department: "Legal", departmentTeam: null }],
        movers: [
          {
            ...boris,
            department: "Legal",
            departmentTeam: null,
            team: sales,
          },
        ],
        pins: [
          { ...boris, team: sales, kept: true, pinnedAt: ada.joinedAt },
          {
            ...boris,
            team: { id: "team-legal", name: "Legal" },
            kept: false,
            pinnedAt: ada.joinedAt,
          },
        ],
      },
    });
    const page = document.body.textContent ?? "";

    expect({
      teams: ["Sales", "Legal", "Ada", "No one yet"].filter(
        (words) => !page.includes(words)
      ),
      said: page.includes("Only the company's own admins can change teams."),
      // Nor are they told to place or move anyone.
      told: ["Add each to one", "until you move them"].filter((words) =>
        page.includes(words)
      ),
      placed: [...document.querySelectorAll("li, [role=listitem]")].filter(
        (row) => wordsOf(row).includes("Boris")
      ).length,
      // What core itself takes from them: letting the directory decide.
      buttons: [...document.querySelectorAll<HTMLElement>("button")].map(
        wordsOf
      ),
    }).toStrictEqual({
      teams: [],
      said: true,
      told: [],
      placed: 4,
      buttons: ["Let the directory decide"],
    });
  });

  it("shows a team it made at once, as core lists it read again", async () => {
    const teams: OrganizationTeam[] = [
      { id: "team-sales", name: "Sales", memberIds: ["ada"] },
    ];
    const { readAgain } = await shownRead({ teams });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      teams.push({ id: "team-support", name: "Support", memberIds: [] });
      return await Promise.resolve(Response.json({ id: "team-support" }));
    });

    await click(found("button", "New team"));
    await typedName("Support");
    const read = readAgain();
    act(() => {
      found("button", "Create team").click();
    });
    await act(async () => {
      await read;
    });

    expect({
      asked,
      dialog: document.querySelector('[role="dialog"]') !== null,
      listed: [...document.querySelectorAll("[aria-label='Teams'] button")]
        .map((button) => button.textContent)
        .filter((name) => name === "Sales" || name === "Support"),
    }).toStrictEqual({
      asked: ["/api/auth/organization/create-team"],
      dialog: false,
      listed: ["Sales", "Support"],
    });
  });

  it("asks for the next team's name afresh after one was made, and after a refusal was cancelled", async () => {
    const teams: OrganizationTeam[] = [];
    await shownRead({ teams });
    vi.stubGlobal("fetch", async () => {
      teams.push({ id: "team-support", name: "Support", memberIds: [] });
      return await Promise.resolve(Response.json({ id: "team-support" }));
    });
    const opened = async () => {
      await click(found("button", "New team"));
      return {
        name: document.querySelector<HTMLInputElement>('[role="dialog"] input')
          ?.value,
        taken: dialogText("dialog").includes("There is a team with this name"),
        refused: dialogText("dialog").includes("couldn't be created"),
      };
    };
    await opened();
    await typedName("Support");
    await click(found("button", "Create team"));
    const afterMade = await opened();
    refusing("SOMETHING_ELSE");
    await typedName("Legal");
    await click(found("button", "Create team"));
    await click(found("button", "Cancel"));

    expect({ afterMade, afterRefused: await opened() }).toStrictEqual({
      afterMade: { name: "", taken: false, refused: false },
      afterRefused: { name: "", taken: false, refused: false },
    });
  });

  it("keeps the dialog open for the next team when one asked for in a dialog closed since is made", async () => {
    await shownRead();
    const answered = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async () => await answered.promise);
    await click(found("button", "New team"));
    await typedName("Support");
    await click(found("button", "Create team"));
    await click(found("button", "Cancel"));
    await click(found("button", "New team"));
    await typedName("Legal");
    await act(async () => {
      answered.resolve(Response.json({ id: "team-support" }));
      await answered.promise;
    });
    await settled();

    expect(
      document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value
    ).toBe("Legal");
  });

  it("starts the next team's name afresh though the dialog it follows is still closing", async () => {
    await shownRead();
    // The dialog's way out, still playing.
    vi.spyOn(Element.prototype, "getAnimations").mockReturnValue([
      Object.assign(new Animation(), {
        finished: Promise.withResolvers<Animation>().promise,
      }),
    ]);
    await click(found("button", "New team"));
    await typedName("Support");
    await click(found("button", "Cancel"));
    const closing = document.querySelectorAll('[role="dialog"]').length;
    await click(found("button", "New team"));

    expect({
      closing,
      name: document.querySelector<HTMLInputElement>('[role="dialog"] input')
        ?.value,
    }).toStrictEqual({ closing: 1, name: "" });
  });

  it("keeps a team's dialog open when another's, closed since, is saved", async () => {
    await shownRead({
      teams: [
        { id: "team-sales", name: "Sales", memberIds: [] },
        { id: "team-legal", name: "Legal", memberIds: [] },
      ],
    });
    const answered = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async () => await answered.promise);
    await click(found("button", "Sales"));
    await typedName("Field sales");
    await click(found("button", "Save changes"));
    await click(found("button", "Cancel"));
    await click(found("button", "Legal"));
    await typedName("Lawyers");
    await act(async () => {
      answered.resolve(Response.json({ ok: true }));
      await answered.promise;
    });
    await settled();

    expect(
      document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value
    ).toBe("Lawyers");
  });

  it("leaves a team its new name when a colleague renamed it while the dialog was open", async () => {
    const teams: OrganizationTeam[] = [
      { id: "team-sales", name: "Sales", memberIds: ["ada"] },
    ];
    const { router } = await shownRead({ teams });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      return await Promise.resolve(Response.json({ ok: true }));
    });
    await click(found("button", "Sales"));
    // Typed and put back: not a change.
    await typedName("Sale");
    await typedName("Sales");
    teams[0] = { id: "team-sales", name: "Field sales", memberIds: ["ada"] };
    await act(async () => {
      await router.invalidate({ sync: true });
    });
    const name = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input'
    )?.value;
    await click(found("button", "Save changes"));

    expect({ name, asked }).toStrictEqual({ name: "Field sales", asked: [] });
  });

  it("changes only whom the person ticked, so someone a colleague added while the dialog was open stays", async () => {
    const eva: Member = {
      ...ada,
      userId: "eva",
      name: "Eva Jansen",
      email: "eva@acme.test",
    };
    const teams: OrganizationTeam[] = [
      { id: "team-sales", name: "Sales", memberIds: ["ada"] },
    ];
    const { router } = await shownRead({ teams, members: [ada, eva] });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      return await Promise.resolve(Response.json({ ok: true }));
    });
    await click(found("button", "Sales"));
    await typedName("Field sales");
    teams[0] = { id: "team-sales", name: "Sales", memberIds: ["ada", "eva"] };
    await act(async () => {
      await router.invalidate({ sync: true });
    });
    const counted = dialogText("dialog").includes("2 people in the team");
    await click(found("button", "Save changes"));

    expect({ counted, asked }).toStrictEqual({
      counted: true,
      asked: ["/api/auth/organization/update-team"],
    });
  });

  it("says in the open dialog why a rename was refused: a name the staff list gives a team not made yet", async () => {
    await shownRead();
    const asked = refusing(staffListTeamRefusals.notMadeYet);

    await click(found("button", "Sales"));
    await typedName("Support");
    await click(found("button", "Save changes"));

    expect({
      asked,
      said: dialogText("dialog").includes(
        "A team on the staff list has this name. It appears here once the staff list is confirmed."
      ),
    }).toStrictEqual({
      asked: ["/api/auth/organization/update-team"],
      said: true,
    });
  });

  it("says in the open dialog why a new team was refused: a name the staff list gives a team not made yet", async () => {
    await shownRead();
    const asked = refusing(staffListTeamRefusals.notMadeYet);

    await click(found("button", "New team"));
    await typedName("Support");
    await click(found("button", "Create team"));

    expect({
      asked,
      said: dialogText("dialog").includes(
        "A team on the staff list has this name. It appears here once the staff list is confirmed."
      ),
    }).toStrictEqual({
      asked: ["/api/auth/organization/create-team"],
      said: true,
    });
  });

  it("says a new team couldn't be created, for any other conflict", async () => {
    await shownRead();
    refusing("SOMETHING_ELSE");

    await click(found("button", "New team"));
    await typedName("Support");
    await click(found("button", "Create team"));

    expect(dialogText("dialog")).toContain(
      "The team couldn't be created. Try again."
    );
  });

  it("says a change raced by a team deleted, or a person removed or taken off, since the page read them", async () => {
    await shownRead();
    const said: string[] = [];
    for (const code of [
      "TEAM_NOT_FOUND",
      "USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION",
      "USER_IS_NOT_A_MEMBER_OF_THE_TEAM",
    ]) {
      refusing(code);
      // oxlint-disable-next-line no-await-in-loop -- one dialog at a time
      await click(found("button", "Sales"));
      // oxlint-disable-next-line no-await-in-loop -- one dialog at a time
      await typedName("Support");
      // oxlint-disable-next-line no-await-in-loop -- one dialog at a time
      await click(found("button", "Save changes"));
      said.push(dialogText("dialog"));
      // oxlint-disable-next-line no-await-in-loop -- one dialog at a time
      await click(found("button", "Cancel"));
    }

    expect(
      said.map((text, index) =>
        text.includes(
          [
            "This team no longer exists. Reload the page.",
            "Someone here is no longer a member of your company. Reload the page.",
            "Someone here is no longer in this team. Reload the page.",
          ][index] ?? ""
        )
      )
    ).toStrictEqual([true, true, true]);
  });

  it("says in the open delete dialog why core kept the team: it is on the staff list", async () => {
    await shownRead();
    const asked = refusing(staffListTeamRefusals.onList);

    await click(found("button", "Actions for Sales"));
    await click(found('[role="menuitem"]', "Delete"));
    await click(found('[role="alertdialog"] button', "Delete"));

    expect({
      asked,
      said: dialogText("alertdialog").includes(
        "This team is on the staff list. Take it off there and confirm the list first."
      ),
    }).toStrictEqual({
      asked: ["/api/auth/organization/remove-team"],
      said: true,
    });
  });

  it("keeps focus on the page after a team is deleted by keyboard: on New team once none is left, else on the team beside it", async () => {
    const last = await focusAfterDeleting(
      [{ id: "team-sales", name: "Sales", memberIds: ["ada"] }],
      "Sales"
    );
    const oneOfThree = await focusAfterDeleting(
      [
        { id: "team-sales", name: "Sales", memberIds: ["ada"] },
        { id: "team-support", name: "Support", memberIds: [] },
        { id: "team-legal", name: "Legal", memberIds: [] },
      ],
      "Support"
    );
    const lastOfTwo = await focusAfterDeleting(
      [
        { id: "team-sales", name: "Sales", memberIds: ["ada"] },
        { id: "team-support", name: "Support", memberIds: [] },
      ],
      "Support"
    );

    expect({ last, oneOfThree, lastOfTwo }).toStrictEqual({
      last: "New team",
      oneOfThree: "Legal",
      lastOfTwo: "Sales",
    });
  });

  it("stays open while a delete runs: Escape and Cancel do nothing until the teams are read again", async () => {
    const teams = threeTeams();
    await shownRead({ teams });
    const { answer } = deletingHeld(teams, "Support");
    await askToDelete("Support");
    await pressDelete();
    await escape();
    const cancel = found('[role="alertdialog"] button', "Cancel");
    cancel.focus();
    await click(cancel);
    const during = document.querySelector('[role="alertdialog"]') !== null;
    await answer();

    expect({
      during,
      after: document.querySelector('[role="alertdialog"]') !== null,
      focus: focusedWords(),
    }).toStrictEqual({ during: true, after: false, focus: "Legal" });
  });

  it("says a team another admin deleted first is gone, and Cancel then lands on a team still listed", async () => {
    const teams = threeTeams();
    await shownRead({ teams });
    const { answer } = deletingHeld(teams, "Legal");
    await askToDelete("Legal");
    await pressDelete();
    // Gone from core before this delete arrived: refused, and gone from the list read again.
    teams.splice(2, 1);
    await answer(
      Response.json({ code: "TEAM_NOT_FOUND", message: "No." }, { status: 404 })
    );
    const said = dialogText("alertdialog").includes(
      "This team no longer exists. Reload the page."
    );
    await click(found('[role="alertdialog"] button', "Cancel"));

    expect({ said, focus: focusedWords() }).toStrictEqual({
      said: true,
      focus: "Support",
    });
  });

  it("lands on a team still listed when the one beside the deleted team went too", async () => {
    const teams = threeTeams();
    await shownRead({ teams });
    const { answer } = deletingHeld(teams, "Support");
    await askToDelete("Support");
    await pressDelete();
    // Legal, after it, deleted by another admin meanwhile.
    teams.splice(2, 1);
    await answer();

    expect(focusedWords()).toBe("Sales");
  });

  it("names the team as it is now when it was renamed while its delete dialog is open", async () => {
    const teams = threeTeams();
    const { router } = await shownRead({ teams });
    await askToDelete("Support");
    teams[1] = { id: "team-support", name: "Help desk", memberIds: [] };
    await act(async () => {
      await router.invalidate();
    });
    await settled();

    expect(document.querySelector('[role="alertdialog"] h2')?.textContent).toBe(
      "Delete Help desk?"
    );
  });

  it("drops the last refusal as a delete is tried again", async () => {
    const teams = threeTeams();
    await shownRead({ teams });
    const first = deletingHeld(teams, "Support");
    await askToDelete("Support");
    await pressDelete();
    // The refusal, and the moment the button shows it, on the test's clock: a press then does nothing.
    vi.useFakeTimers();
    try {
      await first.answer(
        Response.json(
          { code: staffListTeamRefusals.onList, message: "No." },
          { status: 409 }
        ),
        async () => {
          await vi.advanceTimersByTimeAsync(0);
        }
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(durations.hold);
      });
    } finally {
      vi.useRealTimers();
    }
    const refused = dialogText("alertdialog").includes(
      "This team is on the staff list."
    );
    const again = deletingHeld(teams, "Support");
    await pressDelete();
    const retrying = dialogText("alertdialog").includes(
      "This team is on the staff list."
    );
    await again.answer();

    expect({ refused, retrying, focus: focusedWords() }).toStrictEqual({
      refused: true,
      retrying: false,
      focus: "Legal",
    });
  });

  it("lists the people without a team twenty at a time, and all of them on one page while they fit", async () => {
    await shownRead({ placement: peopleToPlace(20) });
    const fitting = toPlace();
    act(() => {
      root?.unmount();
    });
    document.body.innerHTML = "";
    await shownRead({ placement: peopleToPlace(41) });
    const first = toPlace();
    const next = found("button", "Next page");
    next.focus();
    await click(next);
    const second = { ...toPlace(), focus: focusedWords() };
    await click(next);

    expect({
      fitting,
      first,
      second,
      third: { ...toPlace(), focus: focusedWords() },
    }).toStrictEqual({
      fitting: {
        listed: 20,
        first: "Person 01",
        last: "Person 20",
        range: null,
        count: "20 to place",
      },
      first: {
        listed: 20,
        first: "Person 01",
        last: "Person 20",
        range: "Showing 1 – 20 of 41 people",
        count: "41 to place",
      },
      second: {
        listed: 20,
        first: "Person 21",
        last: "Person 40",
        range: "Showing 21 – 40 of 41 people",
        count: "41 to place",
        focus: "Next page",
      },
      third: {
        listed: 1,
        first: "Person 41",
        last: "Person 41",
        range: "Showing 41 – 41 of 41 people",
        count: "41 to place",
        focus: "Next page",
      },
    });
  });

  it("stays on the page someone is placed from, and goes to the one before once it has nobody left", async () => {
    const placement = peopleToPlace(42);
    await shownRead({ placement });
    await click(found("button", "Next page"));
    await placeInSales(placement, "Person 25");
    const middle = toPlace();
    await click(found("button", "Next page"));
    await placeInSales(placement, "Person 42");

    expect({ middle, emptied: toPlace() }).toStrictEqual({
      middle: {
        listed: 20,
        first: "Person 21",
        last: "Person 41",
        range: "Showing 21 – 40 of 41 people",
        count: "41 to place",
      },
      emptied: {
        listed: 20,
        first: "Person 21",
        last: "Person 41",
        range: "Showing 21 – 40 of 40 people",
        count: "40 to place",
      },
    });
  });

  it("says a refused add on whatever page is open, and keeps the team chosen for it", async () => {
    await shownRead({ placement: peopleToPlace(41) });
    const held = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async () => await held.promise);
    await chooseSales("Person 05");
    await pressAdd("Person 05");
    await click(found("button", "Next page"));
    const waiting = alerts();
    await act(async () => {
      held.resolve(
        Response.json({ code: "REFUSED", message: "Refused." }, { status: 409 })
      );
      await held.promise;
    });
    await settled();
    const elsewhere = { first: toPlace().first, alerts: alerts() };
    await click(found("button", "Previous page"));

    const said = "Person 05 couldn't be added to the team. Try again.";
    expect({
      waiting,
      elsewhere,
      back: {
        alerts: alerts(),
        chosen: wordsOf(found("button", "Team for Person 05")),
      },
    }).toStrictEqual({
      waiting: [],
      elsewhere: { first: "Person 21", alerts: [`Person 05${said}`] },
      back: { alerts: [said], chosen: "Sales" },
    });
  });

  it("keeps a chosen team and a running add of someone whom another's add moves to another page", async () => {
    const placement = peopleToPlace(42);
    await shownRead({ placement });
    const first = Promise.withResolvers<Response>();
    const second = Promise.withResolvers<Response>();
    const answers = [first, second];
    vi.stubGlobal("fetch", async () => await answers.shift()?.promise);
    const answer = async (
      held: typeof first,
      response: Response
    ): Promise<void> => {
      await act(async () => {
        held.resolve(response);
        await held.promise;
      });
      await settled();
    };
    await chooseSales("Person 05");
    await pressAdd("Person 05");
    await click(found("button", "Next page"));
    await chooseSales("Person 21");
    await pressAdd("Person 21");
    await chooseSales("Person 22");
    // Two fewer before them, so both move to the first page.
    placement.unplaced = placement.unplaced.filter(
      ({ name }) => name !== "Person 05" && name !== "Person 06"
    );
    await answer(first, Response.json({ ok: true }));
    const moved = { first: toPlace().first, alerts: alerts() };
    await answer(
      second,
      Response.json({ code: "REFUSED", message: "Refused." }, { status: 409 })
    );
    const refused = alerts();
    await click(found("button", "Previous page"));

    const said = "Person 21 couldn't be added to the team. Try again.";
    expect({
      moved,
      refused,
      back: {
        alerts: alerts(),
        chosen: wordsOf(found("button", "Team for Person 22")),
      },
    }).toStrictEqual({
      moved: { first: "Person 23", alerts: [] },
      refused: [`Person 21${said}`],
      back: { alerts: [said], chosen: "Sales" },
    });
  });

  it("stays on the page it stepped back to when the list grows again on a refresh", async () => {
    const placement = peopleToPlace(41);
    await shownRead({ placement });
    await click(found("button", "Next page"));
    await click(found("button", "Next page"));
    await placeInSales(placement, "Person 41");
    const steppedBack = toPlace();

    // Another person joins the unplaced list when the next change refreshes it.
    vi.stubGlobal("fetch", async () => {
      placement.unplaced = [
        ...placement.unplaced.filter(({ name }) => name !== "Person 25"),
        {
          userId: "person-42",
          name: "Person 42",
          email: "person-42@acme.test",
          department: "",
          departmentTeam: null,
        },
        {
          userId: "person-43",
          name: "Person 43",
          email: "person-43@acme.test",
          department: "",
          departmentTeam: null,
        },
      ];
      return await Promise.resolve(Response.json({ ok: true }));
    });
    await chooseSales("Person 25");
    await pressAdd("Person 25");
    await settled();

    expect({ steppedBack, afterGrowth: toPlace() }).toStrictEqual({
      steppedBack: {
        listed: 20,
        first: "Person 21",
        last: "Person 40",
        range: "Showing 21 – 40 of 40 people",
        count: "40 to place",
      },
      afterGrowth: {
        listed: 20,
        first: "Person 21",
        last: "Person 42",
        range: "Showing 21 – 40 of 41 people",
        count: "41 to place",
      },
    });
  });

  it("forgets an earlier refused add and chosen team once someone leaves the list and later returns", async () => {
    const placement = peopleToPlace(4);
    const [person01] = placement.unplaced;
    if (person01 === undefined) {
      throw new TypeError("Missing Person 01");
    }
    await shownRead({ placement });
    vi.stubGlobal(
      "fetch",
      async () =>
        await Promise.resolve(
          Response.json(
            { code: "REFUSED", message: "Refused." },
            { status: 409 }
          )
        )
    );
    await chooseSales("Person 01");
    await pressAdd("Person 01");
    await settled();
    const afterRefusal = alerts();

    // Someone else places Person 01 meanwhile; refreshing via Person 02 removes both.
    vi.stubGlobal("fetch", async () => {
      placement.unplaced = placement.unplaced.filter(
        ({ name }) => name !== "Person 01" && name !== "Person 02"
      );
      return await Promise.resolve(Response.json({ ok: true }));
    });
    await chooseSales("Person 02");
    await pressAdd("Person 02");
    await settled();

    // Person 01 later comes back to the list on a subsequent refresh.
    vi.stubGlobal("fetch", async () => {
      placement.unplaced = [
        person01,
        ...placement.unplaced.filter(({ name }) => name !== "Person 03"),
      ];
      return await Promise.resolve(Response.json({ ok: true }));
    });
    await chooseSales("Person 03");
    await pressAdd("Person 03");
    await settled();

    expect({
      afterRefusal,
      returnedAlerts: alerts(),
      returnedChosen: wordsOf(found("button", "Team for Person 01")),
    }).toStrictEqual({
      afterRefusal: ["Person 01 couldn't be added to the team. Try again."],
      returnedAlerts: [],
      returnedChosen: "Choose a team",
    });
  });

  it("lists who doesn't match the directory, and who is placed by hand, twenty at a time", async () => {
    await shownRead({
      placement: {
        unplaced: [],
        movers: peopleToCheck(21).movers,
        pins: peoplePinned(20).pins,
      },
    });
    const mismatched = "Team doesn’t match the directory";
    const first = listedIn(mismatched);
    const next = found("button", "Next page");
    next.focus();
    await click(next);

    expect({
      first,
      second: { ...listedIn(mismatched), focus: focusedWords() },
      count: /\d+ to check/u.exec(document.body.textContent)?.[0],
      fitting: listedIn("Placed by hand"),
    }).toStrictEqual({
      first: {
        listed: 20,
        first: "Person 01",
        last: "Person 20",
        range: "Showing 1 – 20 of 21 items",
      },
      second: {
        listed: 1,
        first: "Person 21",
        last: "Person 21",
        range: "Showing 21 – 21 of 21 items",
        focus: "Next page",
      },
      count: "21 to check",
      fitting: {
        listed: 20,
        first: "Person 01",
        last: "Person 20",
        range: null,
      },
    });
  });

  it("says a refused take-off and a refused add of one row on whatever page is open", async () => {
    await shownRead({ placement: peopleToCheck(21) });
    const row = found("button", "Team for Person 01").closest("li");
    const refuse = refusalHeld();
    await click(row?.querySelector<HTMLElement>("button") ?? document.body);
    await chooseSales("Person 01");
    await pressAdd("Person 01");
    await click(found("button", "Next page"));
    const waiting = alerts();
    await refuse();
    const elsewhere = alerts();
    await click(found("button", "Previous page"));

    const said = [
      "Person 01 couldn't be taken off Legal. Try again.",
      "Person 01 couldn't be added to the team. Try again.",
    ];
    expect({
      waiting,
      elsewhere,
      back: alerts(),
      chosen: wordsOf(found("button", "Team for Person 01")),
    }).toStrictEqual({
      waiting: [],
      elsewhere: said.map((text) => `Person 01${text}`),
      back: said,
      chosen: "Sales",
    });
  });

  it("says a refused take-off of someone placed by hand on whatever page is open, until it goes through", async () => {
    const placement = peoplePinned(21);
    await shownRead({ placement });
    const refuse = refusalHeld();
    await click(found("button", "Take off Legal"));
    await click(found("button", "Next page"));
    await refuse();
    const elsewhere = { ...listedIn("Placed by hand"), alerts: alerts() };
    await click(found("button", "Previous page"));
    const back = alerts();
    // Taken off this time: core then lists them as kept out.
    vi.stubGlobal("fetch", async () => {
      placement.pins = placement.pins.map((pin) => ({ ...pin, kept: false }));
      return await Promise.resolve(Response.json({ ok: true }));
    });
    await click(found("button", "Take off Legal"));
    await settled();

    const said = "Person 01 couldn't be taken off Legal. Try again.";
    expect({
      elsewhere,
      back,
      after: {
        alerts: alerts(),
        release: wordsOf(
          found(
            "button",
            "Let the directory decide whether Person 01 is in Legal"
          )
        ),
      },
    }).toStrictEqual({
      elsewhere: {
        listed: 1,
        first: "Person 21",
        last: "Person 21",
        range: "Showing 21 – 21 of 21 items",
        alerts: [`Person 01${said}`],
      },
      back: [said],
      after: { alerts: [], release: "Let the directory decide" },
    });
  });

  it("draws a long list of people to tick as it is scrolled, all of it in the end, the team's own first", async () => {
    await shownRead({
      members: manyMembers(120),
      teams: [{ id: "team-sales", name: "Sales", memberIds: ["person-110"] }],
    });
    const { reachEnd } = scrolledByHand();
    await click(found("button", "Sales"));
    const opened = peopleDrawn();
    await reachEnd();
    const further = peopleDrawn();
    await reachEnd();
    const whole = peopleDrawn();
    await reachEnd();

    expect({ opened, further, whole, after: peopleDrawn() }).toStrictEqual({
      opened: {
        drawn: 50,
        first: "Person 110",
        last: "Person 049",
        place: "50 of 120",
      },
      further: {
        drawn: 100,
        first: "Person 110",
        last: "Person 099",
        place: "100 of 120",
      },
      whole: {
        drawn: 120,
        first: "Person 110",
        last: "Person 120",
        place: "120 of 120",
      },
      after: {
        drawn: 120,
        first: "Person 110",
        last: "Person 120",
        place: "120 of 120",
      },
    });
  });

  it("shows saved and unsaved membership when a save is refused halfway, and sends only what is left on retry", async () => {
    const teams: OrganizationTeam[] = [
      {
        id: "team-sales",
        name: "Sales",
        memberIds: ["person-007", "person-008"],
      },
    ];
    await shownRead({ teams, members: manyMembers(8) });
    let refused = "person-002";
    let inFlight: PromiseWithResolvers<boolean> | undefined =
      Promise.withResolvers<boolean>();
    const asked: [string | undefined, string][] = [];
    const sending = { now: 0, most: 0 };
    vi.stubGlobal("fetch", async (url: string, { body }: { body: string }) => {
      const { userId } = z
        .object({ userId: z.string() })
        .parse(JSON.parse(body));
      const action = url.split("/").at(-1);
      asked.push([action, userId]);
      sending.now += 1;
      sending.most = Math.max(sending.most, sending.now);
      if (userId === refused) {
        await Promise.resolve();
        sending.now -= 1;
        return Response.json({ code: "SOMETHING_ELSE" }, { status: 409 });
      }
      await (inFlight?.promise ?? Promise.resolve());
      sending.now -= 1;
      const current = teams[0]?.memberIds ?? [];
      teams[0] = {
        id: "team-sales",
        name: "Sales",
        memberIds:
          action === "remove-team-member"
            ? current.filter((id) => id !== userId)
            : [...current, userId],
      };
      return Response.json({ ok: true });
    });
    await click(found("button", "Sales"));
    await ticked("Person 001");
    await ticked("Person 002");
    await ticked("Person 003");
    await ticked("Person 007");
    await ticked("Person 004");
    await ticked("Person 005");
    await ticked("Person 006");
    await ticked("Person 008");
    // The refusal, and the moment the button shows it, on the test's clock: a press then does nothing.
    vi.useFakeTimers();
    let afterFailure: {
      open: boolean;
      status: string | null | undefined;
      alert: string[];
      rows: ReturnType<typeof rowStates>;
    };
    try {
      await act(async () => {
        found("button", "Save changes").click();
        // Let the six requests start and the refusal settle before the other five answer.
        for (let turn = 0; turn < 10; turn += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one turn after another
          await Promise.resolve();
        }
        inFlight?.resolve(true);
        inFlight = undefined;
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      afterFailure = {
        open: document.querySelector('[role="dialog"]') !== null,
        status: document.querySelector('[role="dialog"] [role="status"]')
          ?.textContent,
        alert: alerts(),
        rows: rowStates(),
      };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(durations.hold);
      });
    } finally {
      vi.useRealTimers();
    }
    const first = asked.splice(0);
    refused = "";
    await click(found("button", "Save changes"));

    expect({
      afterFailure,
      first,
      again: asked,
      most: sending.most,
      closed: document.querySelector('[role="dialog"]') === null,
      members: teams[0]?.memberIds.toSorted(),
    }).toStrictEqual({
      afterFailure: {
        open: true,
        status: "5 people in the team · 3 changes not saved",
        alert: ["Sales couldn't be saved. Try again."],
        rows: [
          { name: "Person 007", checked: false, pending: null },
          { name: "Person 008", checked: false, pending: "Not removed" },
          { name: "Person 001", checked: true, pending: null },
          { name: "Person 002", checked: true, pending: "Not added" },
          { name: "Person 003", checked: true, pending: null },
          { name: "Person 004", checked: true, pending: null },
          { name: "Person 005", checked: true, pending: null },
          { name: "Person 006", checked: true, pending: "Not added" },
        ],
      },
      first: [
        ["add-team-member", "person-001"],
        ["add-team-member", "person-002"],
        ["add-team-member", "person-003"],
        ["remove-team-member", "person-007"],
        ["add-team-member", "person-004"],
        ["add-team-member", "person-005"],
      ],
      again: [
        ["add-team-member", "person-002"],
        ["add-team-member", "person-006"],
        ["remove-team-member", "person-008"],
      ],
      most: 6,
      closed: true,
      members: [
        "person-001",
        "person-002",
        "person-003",
        "person-004",
        "person-005",
        "person-006",
      ],
    });
  });

  it("finds, ticks and saves someone not drawn yet, and changes nobody else", async () => {
    const members = manyMembers(120);
    await shownRead({
      members,
      // Person 001 to Person 060: more than is drawn at first.
      teams: [
        {
          id: "team-sales",
          name: "Sales",
          memberIds: members.slice(0, 60).map(({ userId }) => userId),
        },
      ],
    });
    const { reachEnd } = scrolledByHand();
    const asked: unknown[] = [];
    vi.stubGlobal("fetch", async (url: string, { body }: { body: string }) => {
      asked.push([url.split("/").at(-1), JSON.parse(body)]);
      return await Promise.resolve(Response.json({ ok: true }));
    });
    await click(found("button", "Sales"));
    await reachEnd();
    await searched("person-117");
    const search = peopleDrawn();
    await ticked("Person 117");
    await searched("");
    const cleared = peopleDrawn();
    await ticked("Person 002");
    const counted = document.querySelector(
      '[role="dialog"] [role="status"]'
    )?.textContent;
    await click(found("button", "Save changes"));

    expect({ search, cleared, counted, asked }).toStrictEqual({
      search: {
        drawn: 1,
        first: "Person 117",
        last: "Person 117",
        place: "1 of 1",
      },
      // From the start again, as a list just opened.
      cleared: {
        drawn: 50,
        first: "Person 001",
        last: "Person 050",
        place: "50 of 120",
      },
      counted: "60 people in the team",
      asked: [
        ["add-team-member", { teamId: "team-sales", userId: "person-117" }],
        ["remove-team-member", { teamId: "team-sales", userId: "person-002" }],
      ],
    });
  });

  it("keeps list semantics, draws more when keyboard focus nears the end, and scrolls back to the top on a new search", async () => {
    await shownRead({
      members: manyMembers(120),
      teams: [{ id: "team-sales", name: "Sales", memberIds: [] }],
    });
    const { reachEnd } = scrolledByHand();
    await click(found("button", "Sales"));
    const list = document.querySelector(
      '[aria-label="People to tick"] ul[role="list"]'
    );
    const viewport = document.querySelector<HTMLElement>(
      '[aria-label="People to tick"]'
    );
    if (viewport === null) {
      throw new TypeError("No people viewport");
    }
    // Focus near the end of the first 50 draws the next 50 without waiting on IntersectionObserver.
    const row45 = [
      ...document.querySelectorAll('[aria-label="People to tick"] li'),
    ][44]?.querySelector<HTMLElement>('[role="checkbox"]');
    if (row45 === undefined || row45 === null) {
      throw new TypeError("No row 45 checkbox");
    }
    act(() => {
      row45.focus();
    });
    await settled();
    const afterFocus = peopleDrawn();

    // Scroll down, then narrow with a search: returns to the top and the first 50 matches.
    viewport.scrollTop = 500;
    await searched("Person");
    const afterSearch = {
      ...peopleDrawn(),
      scrollTop: viewport.scrollTop,
    };

    // Firing the same sentinel twice before commit still adds only one step.
    await reachEnd();
    const afterStep = peopleDrawn();

    expect({
      hasListRole: list !== null,
      afterFocus,
      afterSearch,
      afterStep,
    }).toStrictEqual({
      hasListRole: true,
      afterFocus: {
        drawn: 100,
        first: "Person 001",
        last: "Person 100",
        place: "100 of 120",
      },
      afterSearch: {
        drawn: 50,
        first: "Person 001",
        last: "Person 050",
        place: "50 of 120",
        scrollTop: 0,
      },
      afterStep: {
        drawn: 100,
        first: "Person 001",
        last: "Person 100",
        place: "100 of 120",
      },
    });
  });
});
