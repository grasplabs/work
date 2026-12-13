// @vitest-environment happy-dom
import type { WorkflowResourceVersion } from "@grasp-os/shared/workflow-resources";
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

import { VersionSource } from "./version-source.tsx";

// Any published version's source, from that version's menu in History,
// against core's versions and workflowResources as the page reaches them
// over RPC, faked: the builder reads exactly the version whose menu they
// used, named by its label, its definition and each source file to
// download; anyone who doesn't build the workflow is offered nothing.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

/** A published version, as `versions` lists it, with only what the tab reads. */
const published = (version: number): WorkflowResourceVersion => ({
  kind: "workflow",
  resourceId: "workflow-1",
  version,
  contractVersion: `1.${version}.0`,
  label: `26.11.${version}`,
  definitionHash: "definition",
  contractHash: "contract",
  manifestHash: "manifest",
  bindings: [],
  modelSteeredWrites: [],
  build: { hash: "build" },
  author: "ada",
  createdAt: "2026-10-30T09:00:00.000Z",
});

/**
 * The section for a builder when `builder`: what core was asked. With
 * `holding`, core answers version 1's source only once `held` resolves.
 */
const shown = async (
  builder: boolean,
  holding = false
): Promise<{ asked: unknown[]; held: PromiseWithResolvers<null> }> => {
  const asked: unknown[] = [];
  const held = Promise.withResolvers<null>();
  const workflowResources = {
    source: async (id: string, version: number) => {
      await (holding && version === 1 ? held.promise : Promise.resolve());
      asked.push({ source: id, version });
      return {
        files: {
          [holding ? `code/v${version}.ts` : "code/workflow.ts"]:
            "export default {};",
        },
      };
    },
  };
  const versions = {
    definition: async (subject: unknown, version: number) => {
      await Promise.resolve();
      asked.push({ definition: subject, version });
      return "{}";
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: typeof workflowResources;
        versions: typeof versions;
      }) => Promise<T>
    ): Promise<T> => await action({ workflowResources, versions }),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <VersionSource
        builder={builder}
        versions={{ state: "ready", data: [published(2), published(1)] }}
        workflow="workflow-1"
      >
        {(open) =>
          [2, 1].map((version) => (
            <button
              key={version}
              onClick={() => {
                open(version);
              }}
              type="button"
            >
              {`Source of ${version}`}
            </button>
          ))
        }
      </VersionSource>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
    context: { core },
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
    await settled();
  });
  return { asked, held };
};

/** Presses the button whose text is `text`. */
const press = async (text: string): Promise<void> => {
  await act(async () => {
    [...document.querySelectorAll("button")]
      .find((each) => each.textContent.trim() === text)
      ?.click();
    await settled();
  });
};

describe("a version's source", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("reads and lists the definition and source files of exactly the version whose menu was used, named by its label", async () => {
    const { asked } = await shown(true);
    await press("Source of 1");

    expect({
      title: document.querySelector('[role="dialog"] h2')?.textContent.trim(),
      asked,
      downloads: [...document.querySelectorAll("button")]
        .map((each) => each.getAttribute("aria-label"))
        .filter((label) => label?.startsWith("Download") === true),
    }).toStrictEqual({
      title: "Source files of 26.11.1",
      asked: [
        { definition: { kind: "workflow", id: "workflow-1" }, version: 1 },
        { source: "workflow-1", version: 1 },
      ],
      downloads: ["Download definition.json", "Download code/workflow.ts"],
    });
  });

  it("reads nothing and opens nothing for someone who doesn't build the workflow", async () => {
    const { asked } = await shown(false);
    await press("Source of 1");

    expect({
      asked,
      dialog: document.querySelector('[role="dialog"]'),
    }).toStrictEqual({ asked: [], dialog: null });
  });

  it("shows the version opened last when an earlier one's answer comes after it", async () => {
    const { held } = await shown(true, true);
    await press("Source of 1");
    await press("Source of 2");
    await act(async () => {
      held.resolve(null);
      await settled();
    });

    expect({
      title: document.querySelector('[role="dialog"] h2')?.textContent.trim(),
      downloads: [...document.querySelectorAll("button")]
        .map((each) => each.getAttribute("aria-label"))
        .filter((label) => label?.startsWith("Download") === true),
    }).toStrictEqual({
      title: "Source files of 26.11.2",
      downloads: ["Download definition.json", "Download code/v2.ts"],
    });
  });
});
