// @vitest-environment happy-dom
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { PageWithPanel } from "../frame/page-panel.tsx";
import { RunsToggle, useRunsOpen, WorkflowRunsPanel } from "./runs-panel.tsx";

// A workflow's runs beside its canvas, as the frame seats them, with the
// bar's Runs that shows and hides them: open beside the canvas where the
// card has room, never laid over it unasked where it hasn't (a phone, or
// beside the docked chat), and there Runs opens them in a sheet, which
// closes as any sheet does. Each run a link to its own page.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

const ran: WorkflowResourceRun = {
  id: "run-1",
  workflowId: "wf-invoices",
  version: 1,
  manifestHash: "manifest",
  buildHash: "build",
  principal: "ada",
  status: "completed",
  createdAt: "2026-12-01T09:00:00.000Z",
  endedAt: "2026-12-01T09:01:00.000Z",
};

/** The canvas's page, as the workflow's route lays it: Runs in its bar, the runs in its panel. */
const CanvasPage = () => {
  const { open, onOpenChange } = useRunsOpen();
  return (
    <>
      <RunsToggle onOpenChange={onOpenChange} open={open} />
      <p>The canvas</p>
      <WorkflowRunsPanel
        builder={false}
        decisions={[]}
        names={{ people: new Map([["ada", "Ada"]]), me: "max" }}
        onAllRuns={() => {
          // Builders' alone.
        }}
        onOpenChange={onOpenChange}
        open={open}
        runs={{ state: "ready", data: [ran] }}
        workflow="wf-invoices"
      />
    </>
  );
};

/** What watches the card's size: it hears it once, as the browser's first does. */
class Watching {
  readonly #heard: () => void;
  #watching = false;
  constructor(heard: () => void) {
    this.#heard = heard;
  }
  observe() {
    this.#watching = true;
    queueMicrotask(() => {
      if (this.#watching) {
        this.#heard();
      }
    });
  }
  disconnect() {
    this.#watching = false;
  }
}

/** The canvas's page on a card `width` across. */
const opened = async (width: number): Promise<void> => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width, height: 800 })
  );
  const top = createRootRoute({
    component: () => (
      <PageWithPanel>
        <CanvasPage />
      </PageWithPanel>
    ),
  });
  const router = createRouter({
    routeTree: top.addChildren([
      createRoute({ getParentRoute: () => top, path: "/" }),
    ]),
    history: createMemoryHistory(),
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
    await settled();
  });
};

/** The Runs button in the bar. */
const toggle = (): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) => each.textContent.trim() === "Runs"
  );
  if (found === undefined) {
    throw new Error("No Runs button");
  }
  return found;
};

const press = async (): Promise<void> => {
  await act(async () => {
    toggle().click();
    await settled();
  });
};

/** Where the runs stand: beside the canvas, in a sheet over it, or out of sight; and whether Runs says they show. */
const seen = () => {
  const runs = document.querySelector('aside[aria-label="Runs"]');
  let where = "none";
  if (runs !== null) {
    where =
      runs.closest('[data-slot="app-shell-page-panel"]') === null
        ? "sheet"
        : "beside";
  }
  return { where, expanded: toggle().getAttribute("aria-expanded") };
};

describe("a workflow's runs beside its canvas", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", Watching);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("stand beside the canvas where the card has room, each run a link to its page, and Runs hides and shows them", async () => {
    await opened(1200);
    const first = seen();
    const link = document
      .querySelector('aside[aria-label="Runs"] a')
      ?.getAttribute("href");
    await press();
    const hidden = seen();
    await press();
    expect({ first, link, hidden, again: seen() }).toStrictEqual({
      first: { where: "beside", expanded: "true" },
      link: "/workflows/wf-invoices/runs/run-1",
      hidden: { where: "none", expanded: "false" },
      again: { where: "beside", expanded: "true" },
    });
  });

  it("never cover the canvas unasked where the card is narrow: Runs opens them in a sheet, and Escape closes it", async () => {
    await opened(390);
    const first = seen();
    await press();
    const asked = seen();
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await settled();
    });
    expect({ first, asked, closed: seen() }).toStrictEqual({
      first: { where: "none", expanded: "false" },
      asked: { where: "sheet", expanded: "true" },
      closed: { where: "none", expanded: "false" },
    });
  });
});
