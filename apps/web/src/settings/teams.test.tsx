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

import { Route } from "../routes/_shell.settings.teams.tsx";
import { untilShown } from "../test-dom.ts";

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

const nobodyToPlace: DirectoryPlacement = {
  unplaced: [],
  movers: [],
  pins: [],
};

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
 * is in, unless given), each read once `answered` resolves; read again
 * after each change, so a team added to `teams` meanwhile shows. Until
 * core answers, the tab stands as its route's pending view, which shows at
 * once (`defaultPendingMs` 0). `loaded` ends once the tab is read.
 */
const shown = ({
  teams = [{ id: "team-sales", name: "Sales", memberIds: ["ada"] }],
  members = [ada],
  answered = Promise.resolve(true),
}: {
  teams?: OrganizationTeam[];
  members?: Member[];
  answered?: Promise<boolean>;
} = {}) => {
  const session = {
    members: {
      teams: async () => {
        await answered;
        return [...teams];
      },
      list: async () => await Promise.resolve(members),
      directoryPlacement: async () => await Promise.resolve(nobodyToPlace),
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
    beforeLoad: () => ({ identity: { userId: "me", role: "admin" } }),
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
});
