// @vitest-environment happy-dom
import type { BindingApprovalItem } from "@grasp-os/shared/waiting";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { admin } from "../home/home-fixtures.ts";
import { closeHome, openHome, press, said } from "../home/home-harness.tsx";

// A workflow's bindings that wait on an admin, on Home, against core's
// workflowResources as the page reaches them over RPC, faked: each binding
// core offers targets for is approved with exactly the chosen target, for
// the version shown; a connector it offers none for leads to the
// workflow's page, where such kinds are offered targets, and a binding
// nothing serves says it needs a grant; neither offers anything to press.
// One approval core refuses is said on the card, as an alert; one it takes
// is said, and the card stays while another binding of it still waits.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const item: BindingApprovalItem = {
  kind: "bindingApproval",
  id: "bindingApproval:workflow-quotes:2",
  at: null,
  urgent: true,
  waitsOn: { type: "admin" },
  verdicts: [],
  pending: {
    workflow: { id: "workflow-quotes", name: "Quotes" },
    version: 2,
    bindings: [
      {
        alias: "summary",
        kind: "model",
        contractId: "summary-v1",
        offered: [
          {
            target: { kind: "model", model: "openai/gpt-5" },
            label: "openai/gpt-5",
          },
          {
            target: { kind: "model", model: "anthropic/claude" },
            label: "anthropic/claude",
          },
        ],
      },
      {
        alias: "crm",
        kind: "connector",
        contractId: "crm/contacts",
        offered: [],
      },
      {
        alias: "docs",
        kind: "brain",
        contractId: "docs-v1",
        offered: [],
      },
    ],
  },
};

/** The button named `name`. */
const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.getAttribute("aria-label") === name
  );

/** Chooses `target` for the summary binding, as a person does: the list opened, its option pressed. */
const choose = async (target: string) => {
  await press(
    document.querySelector<HTMLElement>(
      '[aria-label="What summary reaches"]'
    ) ?? undefined
  );
  await press(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (each) => each.textContent.trim() === target
    )
  );
};

describe("a workflow's bindings on Home", () => {
  afterEach(() => {
    closeHome();
  });

  it("approves a binding with exactly the target chosen, for the version shown, and keeps the card while another waits", async () => {
    const { asked } = await openHome({ items: [item], who: admin });
    await choose("anthropic/claude");
    await press(button("Approve summary"));
    await vi.waitFor(() => {
      expect(said()).toBe("Approved: summary of Quotes.");
    });

    expect({
      approved: asked.approveBinding,
      kept:
        document.querySelector(
          '[data-home-item="bindingApproval:workflow-quotes:2"]'
        ) !== null,
      done: document.body.textContent.includes("Approve what Quotes reaches"),
    }).toStrictEqual({
      approved: [
        {
          id: "workflow-quotes",
          input: {
            alias: "summary",
            target: { kind: "model", model: "anthropic/claude" },
            reviewed: { version: 2 },
          },
        },
      ],
      kept: true,
      done: true,
    });
  });

  it("leads to the workflow's page for a connector it offers no target for, and says a binding nothing serves needs a grant, with nothing to press", async () => {
    await openHome({ items: [item], who: admin });

    expect({
      approve: [button("Approve crm"), button("Approve docs")],
      grant: document.body.textContent.includes(
        "Nothing this workflow has access to can be used for this. Give the workflow the access it needs, or try again later."
      ),
      leads: [...document.querySelectorAll("a")]
        .filter(
          (link) =>
            link.textContent.trim() === "Approve it on the workflow's page"
        )
        .map((link) => link.getAttribute("href")),
    }).toStrictEqual({
      approve: [undefined, undefined],
      grant: true,
      leads: ["/workflows/workflow-quotes?view=settings&section=files"],
    });
  });

  it("says why core refused an approval on the card, as an alert", async () => {
    await openHome({ items: [item], who: admin, refuse: "approveBinding" });
    await press(button("Approve summary"));
    await vi.waitFor(() => {
      expect(
        document.querySelectorAll("[data-home-item] [role='alert']")
      ).toHaveLength(1);
    });

    expect(said()).toBe("");
  });
});
