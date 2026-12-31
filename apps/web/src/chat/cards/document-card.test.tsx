// @vitest-environment happy-dom
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { DocumentCard } from "./document-card.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const roots: Root[] = [];

/** What the card of `written` reads, and what its picture shows. */
const cardOf = (written: ChatDocumentWritten) => {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    const root = createRoot(host);
    roots.push(root);
    root.render(
      <I18nProvider i18n={i18n}>
        <DocumentCard
          document={written}
          found={{ pages: new Map(), ids: new Map() }}
        />
      </I18nProvider>
    );
  });
  const picture = host.querySelector("[inert]");
  const outside = (each: Element) => picture?.contains(each) !== true;
  return {
    drawn: picture?.textContent ?? "",
    words: [...host.querySelectorAll("section > div > span")]
      .filter(outside)
      .map((each) => each.textContent),
    buttons: [...host.querySelectorAll("button")]
      .filter(outside)
      .map((each) => each.getAttribute("aria-label")),
  };
};

describe("the card of what an agent wrote", () => {
  afterEach(() => {
    act(() => {
      for (const root of roots.splice(0)) {
        root.unmount();
      }
    });
    document.body.replaceChildren();
  });

  it("says a spreadsheet's total and draws its first rows", () => {
    expect(
      cardOf({
        callId: "one",
        title: "Budget",
        tabs: [
          {
            name: "Costs",
            columns: [{ name: "What" }, { name: "Price", type: "number" }],
            rows: [
              ["Desks", 40],
              ["Signs", 2],
              ["Total", { formula: "SUM(B2:B3)" }],
            ],
            total: true,
          },
        ],
      })
    ).toStrictEqual({
      drawn: "WhatPriceDesks40Signs2Total42",
      words: ["Budget", "Excel · Total 42"],
      buttons: ["Open the document: Budget", "Download as Excel"],
    });
  });

  it("counts slides and draws the first, without its notes", () => {
    const card = cardOf({
      callId: "one",
      title: "For the team",
      format: "powerpoint",
      markdown: "# We move\n\nIn March\n\nNotes: Smile.\n\n---\n\n# Why",
    });
    expect(card.words).toStrictEqual(["For the team", "PowerPoint · 2 slides"]);
    expect(card.drawn).toBe("We moveIn March");
  });

  it("says what changed in a later version, and draws only the top of a long text", () => {
    const card = cardOf({
      callId: "one",
      title: "Plan",
      markdown: `The start.\n\n${"More of it.\n\n".repeat(400)}The end.`,
      version: 2,
      changed: "A week later",
    });
    expect(card.words).toStrictEqual([
      "Plan",
      "Word · Version 2 · A week later",
    ]);
    expect(card.drawn).toContain("The start.");
    expect(card.drawn).not.toContain("The end.");
  });
});
