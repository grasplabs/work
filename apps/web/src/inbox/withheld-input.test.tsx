// @vitest-environment happy-dom
import type { UnknownOutcome } from "@grasp-os/shared/connect";
import {
  connectionIdSchema,
  runIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { at } from "../home/home-fixtures.ts";
import { closeHome, openHome, press } from "../home/home-harness.tsx";

// A run's call of unknown outcome on Home, as core lists it (GRA-1999):
// while the run may still read what it read, its input is there to read,
// its card says what happened and what to do, and what the person answers
// goes to core; once core withholds it, its card shows why, nothing of
// it, and only what sends nothing: "It happened".

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const workflowId = workflowResourceIdSchema.parse("workflow-mail");
const context = {
  type: "workflowRun" as const,
  workflowId,
  runId: runIdSchema.parse("run-1"),
};
const input = JSON.stringify({ to: "ben@acme.test", subject: "Invoice 42" });

/** A send of the run whose answer was lost, as core lists it. */
const lostSend: UnknownOutcome = {
  key: {
    subject: { type: "workflow", workflowId },
    connectionId: connectionIdSchema.parse("connection-1"),
    action: "mail.send",
    idempotencyKey: "run-1:send:task",
  },
  connectionName: "Outlook",
  resource: null,
  input,
  sentAt: "2026-11-17T08:00:00.000Z",
  claim: 1,
  origin: {
    mode: "workflow",
    appVersion: null,
    permissionId: "permission-1",
    context,
  },
  cursor: "1.a",
};

/** A button's words as a screen reader hears them: what is hidden from it left out. */
const wordsOf = (element: HTMLElement): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof HTMLElement)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent.trim();
};

/** The card of `lost` on Home: its text and its answers, by label, each whether it is off. */
const opened = async (lost: UnknownOutcome) => {
  const { asked } = await openHome({
    items: [
      {
        kind: "unknownOutcome",
        id: `unknownOutcome:${lost.key.idempotencyKey}`,
        at,
        urgent: true,
        waitsOn: { type: "person", userId: "user-1" },
        verdicts: ["happened", "notHappened"],
        outcome: lost,
      },
    ],
  });
  const card = document.querySelector<HTMLElement>("[data-home-item]");
  const buttons = [...(card?.querySelectorAll("button") ?? [])];
  const titleId = card
    ?.querySelector("section")
    ?.getAttribute("aria-labelledby");
  return {
    asked,
    title: document.querySelector(`[id="${titleId ?? ""}"]`)?.textContent,
    text: card?.textContent ?? "",
    /** Gives the answer named `label`, and confirms it as it is asked once more. */
    answer: async (label: string) => {
      const named = (button: HTMLElement) => wordsOf(button) === label;
      await press(buttons.find(named));
      const dialog = document.querySelector('[role="alertdialog"]');
      await press([...(dialog?.querySelectorAll("button") ?? [])].find(named));
    },
    actions: Object.fromEntries(
      buttons
        .map(
          (button) =>
            [
              wordsOf(button),
              // Out of use, or out of use but reached by Tab to hear why.
              button.disabled ||
                button.getAttribute("aria-disabled") === "true",
            ] as const
        )
        .filter(([label]) =>
          ["It happened", "It didn't happen"].includes(label)
        )
    ),
  };
};

describe("a run's lost write on Home", () => {
  afterEach(() => {
    closeHome();
  });

  it("asks in plain words whether it happened, what to do first and what was sent, and tells core the answer given", async () => {
    const { asked, text, title, answer } = await opened({
      ...lostSend,
      key: { ...lostSend.key, action: "outlook_send_invoice" },
    });

    expect(title).toBe("Did this happen? Send invoice on Outlook");
    expect(text).toContain(
      "Outlook never confirmed this. Check there, then say whether it happened."
    );
    expect(text).toContain("Invoice 42");

    await answer("It didn't happen");
    expect(asked.settle).toMatchObject([
      { kind: "unknownOutcome", claim: 1, verdict: "notHappened" },
    ]);
  });

  it("says a lost write can't be shown for now while it can't be checked, and only takes that it happened", async () => {
    const { input: _input, ...unshown } = lostSend;
    const { text, actions } = await opened({
      ...unshown,
      input: null,
      withheld: "unchecked",
    });

    expect({
      shows: text.includes("Invoice 42"),
      says: text.includes("What was sent can't be shown right now."),
      saysGone: text.includes("no longer kept"),
      actions,
    }).toStrictEqual({
      shows: false,
      says: true,
      saysGone: false,
      actions: { "It happened": false, "It didn't happen": true },
    });
  });
});
