// @vitest-environment happy-dom
import type { Member, RemovedPerson } from "@grasp-os/shared/members";
import type { Role } from "@grasp-os/shared/roles";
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
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Route } from "../routes/_shell.settings.members.tsx";

// Settings › Members and roles through its route, against core's members
// faked: a role is changed from the member's row, and making someone an
// admin, who may then change anyone's role and remove anyone, asks first;
// turned down, nothing is sent; confirmed, core is asked once. Grasp's
// staff see the page as an admin does, but no way to erase someone.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await Route.options.component?.preload?.();

let root: Root | undefined;

const me: Member = {
  userId: "me",
  name: "Sanne",
  email: "sanne@acme.test",
  role: "admin",
  joinedAt: "2026-10-01T09:00:00.000Z",
  suspension: null,
};

const ada: Member = {
  userId: "ada",
  name: "Ada",
  email: "ada@acme.test",
  role: "user",
  joinedAt: "2026-10-02T09:00:00.000Z",
  suspension: null,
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

/** Anything else the page reads: refused, so it shows nothing of it. */
const notHere = async (): Promise<never> => {
  await Promise.resolve();
  throw new Error("Not in this test");
};

/** Bo, whom an admin removed, and nobody erased yet. */
const bo: RemovedPerson = {
  userId: "bo",
  name: "Bo",
  email: "bo@acme.test",
  removedAt: "2026-11-02T09:00:00.000Z",
  erasure: null,
  addressKeptOut: false,
};

/** Cy, whose erasure an admin started and is under way. */
const cy: RemovedPerson = {
  ...bo,
  userId: "cy",
  name: "Cy",
  email: "cy@acme.test",
  erasure: {
    requestedAt: "2026-11-03T09:00:00.000Z",
    completedAt: null,
    areas: [{ area: "identity", state: "pending" }],
  },
};

/**
 * The page, for an admin (or one of Grasp's staff, `staff`), with Ada a
 * user, Bo and Cy removed: every role core was asked to set. Given `read`,
 * the members come once it settles, and the page waits for them in its
 * loading state.
 */
const shown = async ({
  staff = false,
  read,
}: { staff?: boolean; read?: Promise<boolean> } = {}): Promise<
  [string, Role][]
> => {
  const set: [string, Role][] = [];
  let members = [me, ada];
  const known = {
    members: {
      list: async () => {
        await read;
        return members;
      },
      invitations: async () => await Promise.resolve([]),
      guests: async () => await Promise.resolve([]),
      removed: async () =>
        await Promise.resolve({ people: [bo, cy], more: false }),
      setRole: async (userId: string, role: Role): Promise<void> => {
        await Promise.resolve();
        set.push([userId, role]);
        members = members.map((each) =>
          each.userId === userId ? { ...each, role } : each
        );
      },
    },
  };
  // What the test gives, else refused.
  const session = new Proxy(known, {
    get: (target, name) => {
      const part: unknown = Reflect.get(target, name);
      return new Proxy(typeof part === "object" && part !== null ? part : {}, {
        get: (methods, method) => {
          const given: unknown = Reflect.get(methods, method);
          return given ?? notHere;
        },
      });
    },
  });
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const top = createRootRoute();
  // The shell's part: who is signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: me.userId, staff } }),
  });
  const pageAt = {
    id: "/settings/members",
    path: "/settings/members",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ["/settings/members"] }),
    context: { core },
    // Its loading state at once while a read is held, and gone as it comes.
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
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
    const loading = router.load();
    if (read === undefined) {
      await loading;
    }
  });
  await settled();
  return set;
};

const press = async (element: Element | null | undefined): Promise<void> => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** Chooses `role` for Ada from the role on her row, as a person does. */
const choose = async (role: string): Promise<void> => {
  const control = document.querySelector<HTMLElement>(
    '[aria-label="Role of Ada (ada@acme.test)"]'
  );
  await press(control);
  const list = document.querySelector(
    `[id="${control?.getAttribute("aria-controls") ?? ""}"]`
  );
  const option = [
    ...(list ?? document).querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((each) => each.textContent.trim().startsWith(role));
  await press(option);
};

/** The button that opens what each role may do. */
const rolesButton = () =>
  document.querySelector<HTMLButtonElement>('button[aria-label="Roles"]');

/** Whether the page says what each role may do. */
const rolesExplained = (): boolean =>
  document.body.textContent.includes("Manages people, teams and");

/** The button that says `text`. */
const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent.trim() === text
  );

/** The question open over the page, if any: its title. */
const asked = (): string | undefined =>
  document.querySelector('[role="alertdialog"] h2')?.textContent?.trim() ??
  undefined;

/** The open question's button that says `text` (its words for a failure wait unseen after them). */
const answer = (text: string): HTMLElement | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button'),
  ].find((each) => each.textContent.trim().startsWith(text));

/** Takes the page away. */
const unmounted = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

describe("Settings › Members and roles", () => {
  afterEach(unmounted);

  it("changes a role from the member's row at once, but asks before making someone an admin", async () => {
    const set = await shown();
    await choose("Builder");
    const builder = { set: [...set], asked: asked() };

    await choose("Admin");
    const promote = { set: [...set], asked: asked() };
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();
    const turnedDown = { set: [...set], asked: asked() };

    await choose("Admin");
    await press(answer("Make admin"));

    expect({ builder, promote, turnedDown, set, asked: asked() }).toStrictEqual(
      {
        builder: { set: [["ada", "builder"]], asked: undefined },
        promote: { set: [["ada", "builder"]], asked: "Make Ada an admin?" },
        turnedDown: { set: [["ada", "builder"]], asked: undefined },
        set: [
          ["ada", "builder"],
          ["ada", "admin"],
        ],
        asked: undefined,
      }
    );
  });

  it("shows Invite while the people are read, not yet to be pressed, and opens its dialog once they are in", async () => {
    const { promise: read, resolve } = Promise.withResolvers<boolean>();
    await shown({ read });
    const waiting = {
      busy: document.querySelector('[aria-busy="true"]') !== null,
      invite: button("Invite")?.disabled,
    };

    resolve(true);
    await settled();
    const loaded = {
      busy: document.querySelector('[aria-busy="true"]') !== null,
      invite: button("Invite")?.disabled,
    };
    await press(button("Invite"));

    expect({
      waiting,
      loaded,
      dialog: document.querySelector('[role="dialog"] h2')?.textContent,
    }).toStrictEqual({
      waiting: { busy: true, invite: true },
      loaded: { busy: false, invite: false },
      dialog: "Invite people",
    });
  });

  it("opens Roles only once the people are in, so the page's coming never closes it", async () => {
    const { promise: read, resolve } = Promise.withResolvers<boolean>();
    await shown({ read });
    await press(rolesButton());
    const waiting = { off: rolesButton()?.disabled, says: rolesExplained() };

    resolve(true);
    await settled();
    await press(rolesButton());

    expect({
      waiting,
      loaded: { off: rolesButton()?.disabled, says: rolesExplained() },
    }).toStrictEqual({
      waiting: { off: true, says: false },
      loaded: { off: false, says: true },
    });
  });

  const seen = async (staff: boolean) => {
    await shown({ staff });
    const text = document.body.textContent;
    const view = {
      ada: text.includes("ada@acme.test"),
      bo: text.includes("Bo"),
      erases:
        document.querySelector(
          '[aria-label="Actions for Bo (bo@acme.test)"]'
        ) !== null,
      follows:
        document.querySelector(
          '[aria-label="Actions for Cy (cy@acme.test)"]'
        ) !== null,
    };
    unmounted();
    return view;
  };

  it("shows Grasp's staff the members and the people removed as an admin sees them, but no way to erase them, only to follow an erasure", async () => {
    expect({ admin: await seen(false), staff: await seen(true) }).toStrictEqual(
      {
        admin: { ada: true, bo: true, erases: true, follows: true },
        staff: { ada: true, bo: true, erases: false, follows: true },
      }
    );
  });
});
