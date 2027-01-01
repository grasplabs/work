// @vitest-environment happy-dom
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { DocumentCards } from "./document-cards.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const written: ChatDocumentWritten[] = [
  { callId: "one", title: "Plan", markdown: "We move." },
  {
    callId: "two",
    title: "Budget",
    tabs: [
      {
        name: "Costs",
        columns: [
          { name: "What" },
          { name: "Price", type: "number" },
          { name: "Why" },
        ],
        rows: [
          ["Desks", 40, "New"],
          ["Signs", 2, null],
          ["Total", { formula: "SUM(B2:B3)" }, null],
        ],
        total: true,
      },
    ],
  },
  {
    callId: "three",
    title: "List",
    format: "csv",
    tabs: [{ name: "One", columns: [{ name: "What" }], rows: [["Desks"]] }],
  },
  {
    callId: "four",
    title: "For the team",
    format: "powerpoint",
    markdown: "# We move\n\n---\n\n# Why",
  },
  { callId: "five", title: "Letter", markdown: "Dear Nina,", version: 2 },
];

describe("the card of what an agent wrote", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("is one list, a line for each with its kind of file, how it opens and how it is saved", () => {
    const host = document.createElement("div");
    document.body.append(host);
    act(() => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <DocumentCards
            documents={written}
            found={{ pages: new Map(), ids: new Map() }}
          />
        </I18nProvider>
      );
    });
    expect(host.children).toHaveLength(1);
    expect(
      [...host.querySelectorAll("section")].map((row) => [
        ...[...row.querySelectorAll(":scope > span:not([aria-hidden])")].map(
          (each) => each.textContent
        ),
        ...[...row.querySelectorAll("button")].map((each) =>
          each.getAttribute("aria-label")
        ),
      ])
    ).toStrictEqual([
      ["Plan", "Word", "Open the document: Plan", "Download as Word"],
      ["Budget", "Excel", "Open the document: Budget", "Download as Excel"],
      ["List", "CSV", "Open the document: List", "Download as CSV"],
      [
        "For the team",
        "PowerPoint",
        "Open the document: For the team",
        "Download as PowerPoint",
      ],
      ["Letter", "Word", "Open the document: Letter", "Download as Word"],
    ]);
  });
});
