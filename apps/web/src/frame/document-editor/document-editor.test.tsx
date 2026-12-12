import type {
  DocumentCheckInput,
  DocumentCheckResult,
  DocumentRewriteInput,
} from "@grasp-os/shared/document-ai";
// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { DocumentEditor } from "./document-editor.tsx";
import { DocumentTitle } from "./document-title.tsx";
import { DocumentEditorHandle } from "./editor-handle.ts";
import type { DocumentAi } from "./editor-handle.ts";
import { DocumentRibbon } from "./ribbon.tsx";

// The document editor as a page uses it: Markdown in, drawn as the
// document it says, each change back out as Markdown; the page's ribbon,
// drawn outside it and acting on it through the handle, writing into it
// and asking Grasp; read only, the same document with nothing that
// writes; its title, wrapping as
// it grows, Enter going on into the body; and Grasp's writing help on a
// scripted `documentAi`: a rewrite shown as a diff until accepted (one
// step Undo takes back) or discarded, and a check's underlines applied
// or ignored.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// happy-dom has no Popover API, and no `Selection.modify` ProseMirror
// moves the caret with: the editor's floating parts open in the top
// layer, which a test reads as any other element, and a caret a test
// sets stays where it is put.
if (!("showPopover" in HTMLElement.prototype)) {
  Object.assign(HTMLElement.prototype, {
    showPopover: () => {
      // Shown where it is.
    },
    hidePopover: () => {
      // Nothing to hide.
    },
  });
}
if (!("modify" in Selection.prototype)) {
  Object.assign(Selection.prototype, {
    modify: () => {
      // The caret stays where it was put.
    },
  });
}

let root: Root | undefined;

const SOURCE = [
  "# Quote a tender",
  "",
  "Read the **tender** first, then ==check== the dates.",
  "",
  "- [ ] Collect the documents",
  "- [x] Ask legal",
  "",
  "1. Price it",
  "2. Send it",
  "",
  "> [!WARNING]",
  "> Never promise a date.",
  "",
  "| Step | Who |",
  "| --- | --- |",
  "| Price | Sales |",
  "",
  "<details>",
  "<summary>Background</summary>",
  "",
  "Why we quote this way.",
  "",
  "</details>",
].join("\n");

const draw = (props: Parameters<typeof DocumentEditor>[0]) => {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root?.render(
      <I18nProvider i18n={i18n}>
        <DocumentEditor {...props} />
      </I18nProvider>
    );
  });
};

/** The editor under the page's ribbon, both acting through one handle, as a page draws them. */
const drawWithRibbon = (
  props: Parameters<typeof DocumentEditor>[0] & {
    handle: DocumentEditorHandle;
  }
) => {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root?.render(
      <I18nProvider i18n={i18n}>
        <DocumentRibbon
          fullWidth={false}
          handle={props.handle}
          onFullWidthChange={() => {
            // The page's width is the page's.
          }}
        />
        <DocumentEditor {...props} />
      </I18nProvider>
    );
  });
};

const textbox = () =>
  document.querySelector<HTMLElement>('[data-slot="document-editor-document"]');

const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

/** The button whose words start with `words` (a key it answers to may follow). */
const pressable = (words: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((each) =>
    each.textContent.trim().startsWith(words)
  );

/** A scripted `documentAi`: its rewrites' answer and its check's, and what each was asked. */
const scripted = ({
  rewrite = "",
  check = [],
}: {
  rewrite?: string;
  check?: DocumentCheckResult["suggestions"];
}) => {
  const asked: {
    rewrites: DocumentRewriteInput[];
    checks: DocumentCheckInput[];
  } = { rewrites: [], checks: [] };
  const ai: DocumentAi = {
    rewrite: async (input) => {
      asked.rewrites.push(input);
      return await Promise.resolve({ markdown: rewrite, model: "test" });
    },
    check: async (input) => {
      asked.checks.push(input);
      return await Promise.resolve({
        suggestions: check,
        checkedBrain: true,
        model: "test",
      });
    },
  };
  return { ai, asked };
};

/** Settles what an act started: the answers of a scripted `documentAi`. */
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

/** Presses ⌘J (Ctrl+J off a Mac) in the document, as a person asks Grasp. */
const askGrasp = () => {
  const mac = /Mac|iP(?:hone|[ao]d)/u.test(navigator.platform);
  act(() => {
    textbox()?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "j",
        metaKey: mac,
        ctrlKey: !mac,
        bubbles: true,
        cancelable: true,
      })
    );
  });
};

/** The diff card's field to ask for a change. */
const followUpField = () =>
  document.querySelector<HTMLInputElement>(
    '[data-slot="document-editor-ai-diff"] input'
  );

/** Presses Enter in the diff card's follow-up field. */
const enterInFollowUp = () => {
  act(() => {
    followUpField()?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      })
    );
  });
};

describe(DocumentEditor, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("draws the Markdown it is given as the document it says", () => {
    draw({ ariaLabel: "Instructions", value: SOURCE });
    const document_ = textbox();
    expect({
      name: document_?.getAttribute("aria-label"),
      heading: document_?.querySelector("h1")?.textContent,
      bold: document_?.querySelector("strong")?.textContent,
      highlight: document_?.querySelector("mark")?.textContent,
      tasks: [
        ...(document_?.querySelectorAll<HTMLElement>(
          'ul[data-type="taskList"] > li'
        ) ?? []),
      ].map((item) => item.dataset.checked),
      steps: document_?.querySelectorAll("ol > li").length,
      callout: document_?.querySelector<HTMLElement>('[data-type="callout"]')
        ?.dataset.tone,
      cells: [...(document_?.querySelectorAll("th, td") ?? [])].map(
        (cell) => cell.textContent
      ),
      section: document_?.querySelector("summary")?.textContent,
    }).toStrictEqual({
      name: "Instructions",
      heading: "Quote a tender",
      bold: "tender",
      highlight: "check",
      tasks: ["false", "true"],
      steps: 2,
      callout: "warning",
      cells: ["Step", "Who", "Price", "Sales"],
      section: "Background",
    });
  });

  it("writes from the page's ribbon, docked outside it, and hands each change back as Markdown", () => {
    const changes: string[] = [];
    const handle = new DocumentEditorHandle();
    drawWithRibbon({
      ariaLabel: "Instructions",
      value: "Price it",
      handle,
      onValueChange: (markdown) => {
        changes.push(markdown);
      },
    });
    const ribbon = document.querySelector('[data-slot="document-ribbon"]');
    act(() => {
      button("Insert a divider")?.click();
    });
    act(() => {
      button("Undo")?.click();
    });
    act(() => {
      handle.editor?.commands.selectAll();
    });
    act(() => {
      button("Underline")?.click();
    });
    expect({
      ribbon: ribbon?.getAttribute("role"),
      written: textbox()?.getAttribute("contenteditable"),
      changes: changes.map((markdown) => markdown.includes("---")),
      last: changes.at(-1),
    }).toStrictEqual({
      ribbon: "toolbar",
      written: "true",
      changes: [true, false, false],
      last: "<u>Price it</u>",
    });
  });

  it("asks Grasp and checks the writing from the ribbon, where there is writing help", async () => {
    const { ai, asked } = scripted({});
    const handle = new DocumentEditorHandle();
    drawWithRibbon({
      ariaLabel: "Plan",
      value: "We will try to grow revenue.",
      ai,
      handle,
      documentTitle: "Plan",
    });
    act(() => {
      handle.editor?.commands.setTextSelection({ from: 1, to: 29 });
    });
    act(() => {
      pressable("Ask AI")?.click();
    });
    const prompt = document.querySelector(
      '[data-slot="document-editor-ai-prompt"]'
    );
    act(() => {
      pressable("Check writing")?.click();
    });
    await settle();
    expect({
      prompt: prompt !== null,
      checked: asked.checks.map(({ documentTitle }) => documentTitle),
    }).toStrictEqual({ prompt: true, checked: ["Plan"] });
  });

  it("shows a document read only", () => {
    draw({ ariaLabel: "Instructions", value: SOURCE, editable: false });
    expect({
      written: textbox()?.getAttribute("contenteditable"),
      readOnly: textbox()?.getAttribute("aria-readonly"),
      heading: textbox()?.querySelector("h1")?.textContent,
    }).toStrictEqual({
      written: "false",
      readOnly: "true",
      heading: "Quote a tender",
    });
  });

  it("locks the document and says so while Grasp rewrites it", () => {
    draw({ ariaLabel: "Instructions", value: "Old words", rewriting: true });
    expect({
      written: textbox()?.getAttribute("contenteditable"),
      busy: textbox()?.getAttribute("aria-busy"),
      said: document
        .querySelector('[data-slot="document-editor"]')
        ?.textContent.includes("Grasp is rewriting"),
    }).toStrictEqual({
      written: "false",
      busy: "true",
      said: true,
    });
  });

  it("rewrites the passage chosen as a diff, accepted as one step Undo takes back", async () => {
    const { ai, asked } = scripted({ rewrite: "We grow revenue." });
    const handle = new DocumentEditorHandle();
    const changes: string[] = [];
    draw({
      ariaLabel: "Plan",
      value: "We will try to grow revenue.",
      ai,
      handle,
      documentTitle: "Plan",
      onValueChange: (markdown) => {
        changes.push(markdown);
      },
    });
    act(() => {
      handle.editor?.commands.setTextSelection({ from: 1, to: 29 });
    });
    askGrasp();
    const prompt = document.querySelector(
      '[data-slot="document-editor-ai-prompt"]'
    );
    const shorter = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((option) => option.textContent.includes("Shorter"));
    act(() => {
      shorter?.click();
    });
    await settle();
    const diff = document.querySelector(
      '[data-slot="document-editor-ai-diff"]'
    );
    const removed = diff?.querySelector("del")?.textContent;
    const added = diff?.querySelector("ins")?.textContent;
    const unchanged = textbox()?.textContent;
    act(() => {
      pressable("Accept")?.click();
    });
    const accepted = textbox()?.textContent;
    act(() => {
      handle.editor?.commands.undo();
    });
    expect({
      prompt: prompt !== null,
      asked: asked.rewrites.map(
        ({ preset, selection, documentTitle, includeBrainContext }) => ({
          preset,
          selection,
          documentTitle,
          includeBrainContext,
        })
      ),
      removed,
      added,
      unchanged,
      accepted,
      undone: textbox()?.textContent,
      diffGone:
        document.querySelector('[data-slot="document-editor-ai-diff"]') ===
        null,
    }).toStrictEqual({
      prompt: true,
      asked: [
        {
          preset: "shorter",
          selection: "We will try to grow revenue.",
          documentTitle: "Plan",
          includeBrainContext: false,
        },
      ],
      removed: "will try to ",
      added: undefined,
      unchanged: "We will try to grow revenue.",
      accepted: "We grow revenue.",
      undone: "We will try to grow revenue.",
      diffGone: true,
    });
  });

  it("accepts Grasp's suggestion with Enter in the empty follow-up field, and asks for a change once it has words", async () => {
    const { ai, asked } = scripted({ rewrite: "We grow." });
    const handle = new DocumentEditorHandle();
    draw({ ariaLabel: "Plan", value: "We grow revenue.", ai, handle });
    act(() => {
      handle.editor?.commands.setTextSelection({ from: 1, to: 17 });
    });
    askGrasp();
    const shorter = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((option) => option.textContent.includes("Shorter"));
    act(() => {
      shorter?.click();
    });
    await settle();
    act(() => {
      const input = followUpField();
      if (input !== null) {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(input, "More direct");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    enterInFollowUp();
    await settle();
    enterInFollowUp();
    expect({
      asked: asked.rewrites.map(({ preset, instruction, selection }) => ({
        preset,
        instruction,
        selection,
      })),
      text: textbox()?.textContent,
      diffGone:
        document.querySelector('[data-slot="document-editor-ai-diff"]') ===
        null,
    }).toStrictEqual({
      asked: [
        {
          preset: "shorter",
          instruction: undefined,
          selection: "We grow revenue.",
        },
        {
          preset: undefined,
          instruction: "More direct",
          selection: "We grow.",
        },
      ],
      text: "We grow.",
      diffGone: true,
    });
  });

  it("leaves the document as it was when Grasp's suggestion is discarded", async () => {
    const { ai } = scripted({ rewrite: "Something else entirely." });
    const handle = new DocumentEditorHandle();
    draw({ ariaLabel: "Plan", value: "Keep these words.", ai, handle });
    act(() => {
      handle.editor?.commands.setTextSelection({ from: 1, to: 18 });
    });
    askGrasp();
    const improve = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((option) => option.textContent.includes("Improve"));
    act(() => {
      improve?.click();
    });
    await settle();
    const shown =
      document.querySelector('[data-slot="document-editor-ai-diff"]') !== null;
    act(() => {
      pressable("Discard")?.click();
    });
    expect({
      shown,
      text: textbox()?.textContent,
      diffGone:
        document.querySelector('[data-slot="document-editor-ai-diff"]') ===
        null,
    }).toStrictEqual({
      shown: true,
      text: "Keep these words.",
      diffGone: true,
    });
  });

  it("fixes every grammar mistake in one step, their marks gone with them and the rest kept", async () => {
    const { ai } = scripted({
      check: [
        {
          id: "one",
          category: "spelling_grammar",
          quote: "recieve",
          replacement: "receive",
          reason: "Spelling.",
        },
        {
          id: "two",
          category: "spelling_grammar",
          quote: "it it",
          replacement: "it",
          reason: "Said twice.",
        },
        {
          id: "three",
          category: "clarity_tone",
          quote: "late",
          replacement: "behind schedule",
          reason: "Clearer.",
        },
      ],
    });
    const handle = new DocumentEditorHandle();
    draw({ ariaLabel: "Letter", value: "We recieve it it late.", ai, handle });
    act(() => {
      handle.check();
    });
    await settle();
    const marked = new Set(
      [
        ...(textbox()?.querySelectorAll<HTMLElement>("[data-suggestion]") ??
          []),
      ].map((mark) => mark.dataset.suggestion)
    ).size;
    act(() => {
      pressable("Fix all grammar")?.click();
    });
    const fixed = textbox()?.textContent;
    const left = [
      ...(textbox()?.querySelectorAll<HTMLElement>("[data-suggestion]") ?? []),
    ].map((mark) => [mark.dataset.suggestion, mark.textContent]);
    act(() => {
      handle.editor?.commands.undo();
    });
    expect({
      marked,
      fixed,
      left,
      undone: textbox()?.textContent,
    }).toStrictEqual({
      marked: 3,
      fixed: "We receive it late.",
      left: [["three", "late"]],
      undone: "We recieve it it late.",
    });
  });

  it("underlines what a check finds, and applies or ignores each suggestion", async () => {
    const { ai, asked } = scripted({
      check: [
        {
          id: "one",
          category: "spelling_grammar",
          quote: "recieve",
          replacement: "receive",
          reason: "Spelling.",
        },
        {
          id: "two",
          category: "clarity_tone",
          quote: "very very",
          replacement: "very",
          reason: "Said twice.",
        },
      ],
    });
    const handle = new DocumentEditorHandle();
    draw({
      ariaLabel: "Letter",
      value: "We recieve it. It is very very late.",
      ai,
      handle,
      documentTitle: "Letter",
    });
    act(() => {
      handle.check();
    });
    await settle();
    const underlined = [
      ...(textbox()?.querySelectorAll<HTMLElement>("[data-suggestion]") ?? []),
    ].map((mark) => [mark.dataset.suggestion, mark.textContent]);
    act(() => {
      button("Next suggestion")?.click();
    });
    const popover = document.querySelector(
      '[data-slot="document-editor-suggestion"]'
    );
    const reason = popover?.textContent.includes("Spelling.");
    act(() => {
      pressable("Apply")?.click();
    });
    const applied = textbox()?.textContent;
    act(() => {
      pressable("Ignore")?.click();
    });
    expect({
      asked: asked.checks.map(({ documentTitle, markdown }) => ({
        documentTitle,
        markdown,
      })),
      underlined,
      reason,
      applied,
      left: textbox()?.querySelectorAll("[data-suggestion]").length,
      text: textbox()?.textContent,
    }).toStrictEqual({
      asked: [
        {
          documentTitle: "Letter",
          markdown: "We recieve it. It is very very late.",
        },
      ],
      underlined: [
        ["one", "recieve"],
        ["two", "very very"],
      ],
      reason: true,
      applied: "We receive it. It is very very late.",
      left: 0,
      text: "We receive it. It is very very late.",
    });
  });
});

describe(DocumentTitle, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("wraps a long title over lines, one line written, and Enter goes on", () => {
    const typed: string[] = [];
    let entered = 0;
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        <I18nProvider i18n={i18n}>
          <DocumentTitle
            ariaLabel="Title"
            editable
            onChange={(value) => {
              typed.push(value);
            }}
            onEnter={() => {
              entered += 1;
            }}
            placeholder="Untitled document"
            value="A plan for the quarter that runs on over more than one line"
          />
        </I18nProvider>
      );
    });
    const field = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Title"]'
    );
    act(() => {
      field?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        })
      );
    });
    expect({
      field: field?.tagName,
      grows: field?.parentElement?.dataset.value,
      entered,
      typed,
    }).toStrictEqual({
      field: "TEXTAREA",
      grows: "A plan for the quarter that runs on over more than one line",
      entered: 1,
      typed: [],
    });
  });

  it("is the page's heading when it can't be written", () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        <I18nProvider i18n={i18n}>
          <DocumentTitle
            ariaLabel="Title"
            editable={false}
            placeholder="Untitled document"
            value="Quote a tender"
          />
        </I18nProvider>
      );
    });
    expect(document.querySelector("h1")?.textContent).toBe("Quote a tender");
  });
});
