// @vitest-environment happy-dom
import { teamGroupTeamsMax } from "@grasp-os/shared/brain";
import type { Team, TeamGroupInput, Workspace } from "@grasp-os/shared/brain";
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

import { OrganizeSpacesDialog } from "./organize-spaces-dialog.tsx";
import { testWorkspace } from "./test-workspace.ts";

// An admin arranging the Brain's spaces, against core faked at the session: core keeps the
// spaces and their revision, and refuses a save made in place of a set that is no longer
// the latest (apps/core/test/brain-team-groups.test.ts holds core to that).

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

interface Saved {
  revision: string | null;
  groups: TeamGroupInput[];
}

/** The dialog open on what the route reads; `core` is what core keeps, which a test may change. */
const shown = async (first: Workspace) => {
  const saves: Saved[] = [];
  const core = { workspace: first, saves };
  const session = {
    brain: {
      saveTeamGroups: async (
        revision: string | null,
        groups: TeamGroupInput[]
      ) => {
        core.saves.push({ revision, groups });
        if (revision !== core.workspace.teamGroupsRevision) {
          throw Object.assign(new Error("The spaces changed."), {
            code: "brain.spaces_changed",
          });
        }
        return await Promise.resolve([]);
      },
    },
  };
  const page = createRootRoute({
    loader: () => core.workspace,
    component: () => (
      <OrganizeSpacesDialog
        onOpenChange={() => {}}
        open
        workspace={page.useLoaderData()}
      />
    ),
  });
  const router = createRouter({
    routeTree: page,
    history: createMemoryHistory(),
    context: {
      core: {
        withSession: async <T,>(
          action: (given: typeof session) => Promise<T>
        ): Promise<T> => await action(session),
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
  return { core, router };
};

/** The field labelled `label`. */
const field = (label: string): HTMLInputElement => {
  const found = document.querySelector(`input[aria-label="${label}"]`);
  if (!(found instanceof HTMLInputElement)) {
    throw new TypeError(`No ${label} field`);
  }
  return found;
};

/** Types `value` into the field labelled `label`. */
const fill = async (label: string, value: string): Promise<void> => {
  const input = field(label);
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** The button named, or saying, `name`. */
const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      each.getAttribute("aria-label") === name ||
      each.textContent.trim() === name
  );

const press = async (name: string): Promise<void> => {
  await act(async () => {
    button(name)?.click();
    await Promise.resolve();
  });
};

describe("organizing the Brain's spaces", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("saves a draft in place of the set it was made from, even when the route reads a newer one meanwhile, and offers that newer set again", async () => {
    const { core, router } = await shown(testWorkspace());
    await fill("Name of space 1", "Front desk");

    // Another admin renames Back office; the route reads the spaces again while this draft is open.
    core.workspace = {
      ...core.workspace,
      teamGroups: core.workspace.teamGroups.map((group) =>
        group.id === "group-back"
          ? { ...group, name: "Finance and risk" }
          : group
      ),
      teamGroupsRevision: "save-2",
    };
    await act(async () => {
      await router.invalidate();
    });
    const draft = [
      field("Name of space 1").value,
      field("Name of space 2").value,
    ];

    await press("Save changes");
    const sent = core.saves.map((save) => save.revision);
    const offered = button("Reload spaces") !== undefined;

    await press("Reload spaces");
    await act(async () => {
      await Promise.resolve();
    });

    expect({
      draft,
      sent,
      offered,
      reloaded: [
        field("Name of space 1").value,
        field("Name of space 2").value,
      ],
    }).toStrictEqual({
      draft: ["Front desk", "Back office"],
      sent: ["save-1"],
      offered: true,
      reloaded: ["Front office", "Finance and risk"],
    });
  });

  it("names each row's actions by its place, so two spaces of one name are told apart", async () => {
    await shown(testWorkspace());
    await fill("Name of space 2", "Front office");

    expect(
      [
        "Remove space 1, Front office",
        "Remove space 2, Front office",
        "Move space 2, Front office, up",
      ].map((name) => button(name) !== undefined)
    ).toStrictEqual([true, true, true]);
  });

  it("says which space holds more teams than core keeps in one, and saves nothing until it holds fewer", async () => {
    const workspace = testWorkspace();
    const teams: Team[] = Array.from(
      { length: teamGroupTeamsMax + 1 },
      (_, index) => ({
        id: `team-${index}`,
        name: `Team ${index}`,
        sourceId: "src-service",
        counts: [],
        stakeholders: [],
      })
    );
    const { core } = await shown({
      ...workspace,
      teams,
      teamGroups: [
        {
          id: "group-all",
          name: "Everyone",
          teamIds: teams.map((team) => team.id),
        },
      ],
    });

    await press("Save changes");

    expect({
      said: document.body.textContent.includes(
        `Space 1 can hold up to ${teamGroupTeamsMax} teams. Move some to another space.`
      ),
      invalid: field("Name of space 1").getAttribute("aria-invalid"),
      disabled: button("Save changes")?.disabled,
      saves: core.saves.length,
    }).toStrictEqual({ said: true, invalid: "true", disabled: true, saves: 0 });
  });
});
