// @vitest-environment happy-dom
import { teamErrors } from "@grasp-os/shared/members";
import type { DirectoryPlacement, Member } from "@grasp-os/shared/members";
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

import { TeamsPanel } from "./teams.tsx";

// Settings › Members › Teams: creating a team and renaming one in its
// dialog, and deleting one, as the admin hears why core refused it (core's
// organization-teams.ts, GRA-2055): in the dialog they are in, while it
// stays open. Core answers the reads, and every change as `refused` says.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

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

/** What core refuses every change with, and the changes it was asked for. */
const changes: { refused: Error; asked: string[] } = {
  refused: new Error("Not refused yet."),
  asked: [],
};

/** Core refusing every change with `error`; answers what it is asked. */
const refusing = (error: Error): string[] => {
  changes.refused = error;
  changes.asked = [];
  return changes.asked;
};

/** A change core is asked for, refused as `refusing` says. */
const change =
  (name: string) =>
  async (..._args: unknown[]): Promise<never> => {
    changes.asked.push(name);
    return await Promise.reject(changes.refused);
  };

/** The Teams tab, with one team, Sales, that Ada is in. */
const shown = async (): Promise<void> => {
  const session = {
    members: {
      teams: async () =>
        await Promise.resolve([
          { id: "team-sales", name: "Sales", memberIds: ["ada"] },
        ]),
      list: async () => await Promise.resolve([ada]),
      directoryPlacement: async () => await Promise.resolve(nobodyToPlace),
      createTeam: change("createTeam"),
      renameTeam: change("renameTeam"),
      deleteTeam: change("deleteTeam"),
      addTeamMember: change("addTeamMember"),
      removeTeamMember: change("removeTeamMember"),
    },
  };
  const core = {
    withSession: async <T,>(
      run: (reached: typeof session) => Promise<T>
    ): Promise<T> => await run(session),
  };
  const router = createRouter({
    routeTree: createRootRoute({ component: TeamsPanel }),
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

describe("Settings › Members › Teams", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("says in the open dialog why a rename was refused: a name the staff list gives a team not made yet", async () => {
    await shown();
    const asked = refusing(teamErrors.create("team.name_on_staff_list"));

    await click(found("button", "Sales"));
    await typedName("Support");
    await click(found("button", "Save changes"));

    expect({
      asked,
      said: dialogText("dialog").includes(
        "A team on the staff list has this name. It appears here once the staff list is confirmed."
      ),
    }).toStrictEqual({
      asked: ["renameTeam"],
      said: true,
    });
  });

  it("says in the open dialog why a new team was refused: a name the staff list gives a team not made yet", async () => {
    await shown();
    const asked = refusing(teamErrors.create("team.name_on_staff_list"));

    await click(found("button", "New team"));
    await typedName("Support");
    await click(found("button", "Create team"));

    expect({
      asked,
      said: dialogText("dialog").includes(
        "A team on the staff list has this name. It appears here once the staff list is confirmed."
      ),
    }).toStrictEqual({
      asked: ["createTeam"],
      said: true,
    });
  });

  it("says a new team couldn't be created, for a failure core doesn't explain", async () => {
    await shown();
    refusing(new Error("Something else."));

    await click(found("button", "New team"));
    await typedName("Support");
    await click(found("button", "Create team"));

    expect(dialogText("dialog")).toContain(
      "The team couldn't be created. Try again."
    );
  });

  it("says a change raced by a team deleted, or a person removed or taken off, since the page read them", async () => {
    await shown();
    const said: string[] = [];
    for (const code of [
      "team.not_found",
      "team.person_gone",
      "team.not_in_team",
    ] as const) {
      refusing(teamErrors.create(code));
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
    await shown();
    const asked = refusing(teamErrors.create("team.on_staff_list"));

    await click(found("button", "Actions for Sales"));
    await click(found('[role="menuitem"]', "Delete"));
    await click(found('[role="alertdialog"] button', "Delete"));

    expect({
      asked,
      said: dialogText("alertdialog").includes(
        "This team is on the staff list. Take it off there and confirm the list first."
      ),
    }).toStrictEqual({
      asked: ["deleteTeam"],
      said: true,
    });
  });
});
